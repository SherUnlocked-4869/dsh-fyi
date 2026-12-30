import { randomUUID } from 'node:crypto'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { languageOf, type Language, type Settings } from '../core/config.js'
import { limitExplanation, parseExplanation, parseProposal } from '../core/parser.js'
import { explanationPrompt, observerPrompt } from '../core/prompts.js'
import { archive, backoff, interrupted, remember, replaceSession, restoreHistory, restoreObservations, topicKey,
  type ExplanationStyle, type HistoryEntry, type Observation, type Scope,
  type SessionState, type State, type TopicList, type Topics, type View } from '../core/state.js'
import { dueStep, emptyUsage, nextStep, reachedLimit, type Control, type Status, type Usage } from '../core/observation.js'
import { excerpt, locateSource, type Frame } from './references.js'
import { history, lists, record, replaceLists } from './topics.js'
import type { Meter } from './generate.js'

interface Snapshot extends Frame { options: GenerateOptions }

export interface Ports {
  settings(): Settings
  save(state: State): Promise<void>
  generate(snapshot: GenerateOptions, prompt: string, settings: Settings, signal: AbortSignal, meter: Meter): Promise<string>
  workspace?(id: string): Scope
  messages?(id: string): GenerateOptions['messages']
  frame?(id: string, message: string): Frame | undefined
  current?(id: string): Promise<Snapshot | undefined>
  now(): number
  error(error: unknown): void
}
export type Action = 'expand' | 'known' | 'dismiss' | 'helpful' | 'irrelevant' | 'unclear' | 'chat' | 'chat-confirm'
  | 'later' | 'restore' | 'remove' | 'share' | ExplanationStyle
interface Job {
  controller: AbortController; done: Promise<void>; token: string; language: Language
  purpose: 'observation' | 'explanation'; usage: Usage; turn: number
}

// 卸载不等待忽略取消信号的适配器；迟到响应仍有拒绝处理，不能写入状态。
function abortable(signal: AbortSignal, run: () => Promise<string>): Promise<string> {
  let abort: () => void
  return new Promise<string>((resolve, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    else run().then(resolve, reject)
  }).finally(() => signal.removeEventListener('abort', abort))
}

export class Engine {
  private tail: Promise<void> = Promise.resolve()
  private jobs = new Map<string, Job>()
  private pendingUsage = new Map<string, Pick<Job, 'turn' | 'usage'>>()
  private snapshots = new Map<string, Snapshot>()
  private frames = new Map<string, Frame>()
  private stops = new Map<string, number>()
  private leases = new Map<string, ReturnType<typeof setTimeout>>()
  private presence = new Map<string, Map<string, { time: number; locale?: string }>>()
  private feedback = new Map<string, ReturnType<typeof setTimeout>>()
  private settingsKey: string
  private generation = 0
  private closed = false
  constructor(private state: State, private ports: Ports) {
    // 检查和提醒计数独立保存，不随最多 32 条提醒视图一起淘汰。
    this.state = { ...state, observations: restoreObservations(state), sessions: state.sessions.map(restoreHistory) }
    this.settingsKey = JSON.stringify(ports.settings())
    for (const session of state.sessions) if (session.view?.kind === 'asked') this.armFeedback(session.id, session.view)
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.tail.then(operation)
    this.tail = task.then(() => {}, error => this.ports.error(error))
    return task
  }
  private async commit(next: State): Promise<void> {
    await this.ports.save(next)
    this.state = next
  }
  private session(id: string): SessionState {
    return this.state.sessions.find(session => session.id === id) ?? { id }
  }
  private async put(session: SessionState): Promise<void> {
    const next = session.view ? remember(session, session.view) : session
    await this.commit(replaceSession(this.state, next, this.ports.now()))
  }
  private cancel(id: string): void {
    const job = this.jobs.get(id)
    if (!job) return
    job.controller.abort()
    this.jobs.delete(id)
    if (job.purpose === 'observation') job.usage.result = 'cancelled'
    // 触发取消的读取和已排队的读取都可能先于保存完成，期间仍须看到本轮最终用量。
    const pending = { turn: job.turn, usage: job.usage }
    this.pendingUsage.set(id, pending)
    void this.enqueue(async () => {
      try { await this.saveUsage(id, job) }
      finally { if (this.pendingUsage.get(id) === pending) this.pendingUsage.delete(id) }
    })
  }
  private language(id: string, settings = this.ports.settings()): Language {
    // 同一会话优先使用最早仍在线的客户端，避免不同语言的心跳反复取消任务。
    return languageOf(settings.language, this.presence.get(id)?.values().next().value?.locale)
  }
  private clearFeedback(id: string): void {
    clearTimeout(this.feedback.get(id))
    this.feedback.delete(id)
  }
  private armFeedback(id: string, view: View): void {
    this.clearFeedback(id)
    const timer = setTimeout(() => {
      this.feedback.delete(id)
      void this.enqueue(async () => {
        const session = this.session(id)
        if (!this.closed && session.view?.id === view.id && session.view.kind === 'asked') {
          await this.put({ ...session, view: undefined })
        }
      })
    }, Math.max(0, (view.expiresAt ?? 0) - this.ports.now()))
    timer.unref()
    this.feedback.set(id, timer)
  }
  private sync(): Settings {
    const settings = this.ports.settings()
    const key = JSON.stringify(settings)
    if (key !== this.settingsKey) {
      this.generation++
      for (const id of this.jobs.keys()) this.cancel(id)
      if (!settings.enabled) this.snapshots.clear()
      this.settingsKey = key
    }
    return settings
  }
  // 配置与在线状态可以在异步写入期间同步变化。恢复后不能沿用失效的发送资格。
  private guard(id: string, observation = false): () => boolean {
    const generation = this.generation
    const stop = this.stops.get(id)
    const clients = this.presence.get(id)
    const language = this.language(id)
    return () => !this.closed && this.sync().enabled && generation === this.generation
      && (!observation || this.stops.get(id) === stop)
      && this.visible(id) && this.presence.get(id) === clients && language === this.language(id)
  }
  private dropPresence(id: string): void {
    this.cancel(id)
    this.presence.delete(id)
    this.stops.delete(id)
    this.snapshots.delete(id)
    clearTimeout(this.leases.get(id))
    this.leases.delete(id)
  }
  private scheduleExpiry(id: string): void {
    const clients = this.presence.get(id)
    if (!clients?.size || this.leases.has(id)) return
    const first = Math.min(...Array.from(clients.values(), client => client.time))
    const timer = setTimeout(() => {
      this.leases.delete(id)
      if (!this.closed && this.visible(id)) this.scheduleExpiry(id)
    }, Math.max(1, first + this.ports.settings().presenceLeaseMs - this.ports.now()))
    timer.unref()
    this.leases.set(id, timer)
  }
  private visible(id: string): boolean {
    const lease = this.ports.settings().presenceLeaseMs
    const clients = this.presence.get(id)
    if (!clients) return false
    const previous = this.language(id)
    for (const [client, value] of clients) if (this.ports.now() - value.time >= lease) clients.delete(client)
    if (previous !== this.language(id)) this.cancel(id)
    if (clients.size) return true
    this.dropPresence(id)
    return false
  }

  presenceUpdate(id: string, clientId: string, visible: boolean, locale?: string): void {
    if (this.closed) return
    this.visible(id)
    const previous = this.language(id)
    const clients = this.presence.get(id) ?? new Map<string, { time: number; locale?: string }>()
    if (visible) clients.set(clientId, { time: this.ports.now(), locale: locale ?? clients.get(clientId)?.locale })
    else clients.delete(clientId)
    if (clients.size) {
      this.presence.set(id, clients)
      this.scheduleExpiry(id)
    } else this.dropPresence(id)
    if (previous !== this.language(id)) this.cancel(id)
    this.sync()
  }

  track(id: string, frame: Frame): void {
    if (!this.closed) this.frames.set(id, { turn: frame.turn, step: frame.step })
  }

  beginTurn(id: string, turn: number, inputCount: number, newRound = true): void {
    if (this.closed) return
    if (newRound && this.frames.get(id)?.turn !== turn) this.track(id, { turn, step: 1 })
    if (inputCount > 0) {
      if (this.jobs.get(id)?.turn !== turn) this.cancel(id)
      if (this.snapshots.get(id)?.turn !== turn) this.snapshots.delete(id)
    }
    void this.enqueue(async () => {
      if (this.closed || !this.sync().enabled) return
      let session = this.session(id)
      const view = session.view
      if (view?.kind === 'asked') {
        if (!newRound) return
        this.clearFeedback(id)
        session = { ...session, view: undefined }
      } else if (view && inputCount > 0 && turn !== (view.turn ?? session.offeredTurn)
        && (view.kind === 'explained' || view.kind === 'explaining' || view.kind === 'failed' || view.reopened)) {
        session = archive(session, view)
      } else if ((view?.kind === 'offer' || view?.kind === 'explained') && inputCount > 0) {
        const promptsSurvived = view.promptsSurvived + inputCount
        if (view.kind === 'offer' && promptsSurvived >= 2) {
          const isolated = this.scope(id).id !== 'global'
          const ignored = (isolated ? session.ignored ?? 0 : this.state.ignored) + 1
          const counters = { ignored, skip: backoff(ignored) }
          await this.commit(replaceSession(isolated ? this.state : { ...this.state, ...counters },
            { ...session, ...(isolated && counters), view: undefined }, this.ports.now()))
          return
        } else session = { ...session, view: { ...view, promptsSurvived } }
      } else return
      await this.put(session)
    })
  }

  private scope(id: string): Scope {
    return this.ports.settings().topicScope === 'workspace' && this.ports.workspace
      ? this.ports.workspace(id) : { id: 'global', label: '' }
  }
  private observation(id: string, turn?: number): Observation | undefined {
    const row = this.state.observations?.find(item => item.id === id && item.turn === turn)
    const pending = this.pendingUsage.get(id)
    return row && pending?.turn === row.turn ? { ...row, usage: pending.usage } : row
  }
  private updateObservation(observation: Observation): State {
    return { ...this.state, observations: [...this.state.observations!.filter(item => item.id !== observation.id), observation] }
  }
  private async saveUsage(id: string, job: Job): Promise<void> {
    const observation = this.observation(id, job.turn)
    if (observation) await this.commit(this.updateObservation({ ...observation, usage: { ...job.usage } }))
  }
  private status(id: string): Status {
    const settings = this.ports.settings()
    const frame = this.frames.get(id)
    const control = this.state.controls?.find(item => item.id === id)
    const muted = !!control?.muted
    const paused = control?.pausedTurn !== undefined && control.pausedTurn === frame?.turn
    const session = this.session(id)
    const scope = this.scope(id)
    const skip = scope.id === 'global' ? this.state.skip : session.skip ?? 0
    // 插件刚重载、尚未收到新步骤时保留上一次统计，不把历史轮次当成本轮操作目标。
    const observation = frame ? this.observation(id, frame.turn) : this.state.observations?.find(item => item.id === id)
    const job = this.jobs.get(id)
    const usage = job && job.turn === frame?.turn ? job.usage : observation?.usage ?? emptyUsage()
    const reason = muted ? 'muted' : paused ? 'paused' : job ? job.purpose === 'observation' ? 'checking' : 'explaining'
      : session.view ? 'active' : !frame ? 'waiting'
      : reachedLimit(settings, observation) ?? (settings.schedule === 'manual' ? 'manual' : skip ? 'backoff' : 'ready')
    return {
      ...frame, checks: observation?.checks ?? 0, manual: observation?.manual ?? 0, reminders: observation?.reminders ?? 0,
      maxChecksPerTurn: settings.maxChecksPerTurn, maxRemindersPerTurn: settings.maxRemindersPerTurn,
      usage: { ...usage }, reason, paused, muted, skip, scope: scope.id,
      next: frame && ['ready', 'backoff'].includes(reason) ? nextStep(settings, frame.step, observation) : undefined,
      canManual: settings.enabled && ['ready', 'backoff', 'manual'].includes(reason),
      canRewrite: !!session.view && !!this.source(id, session.view) && !job,
    }
  }
  capture(id: string, turn: number, step: number, options: GenerateOptions): void {
    this.track(id, { turn, step })
    if (this.closed || !this.sync().enabled || !this.visible(id)) return
    const snapshot = { turn, step, options }
    this.snapshots.set(id, snapshot)
    this.scheduleExpiry(id)
    const valid = this.guard(id, true)
    void this.enqueue(() => this.observe(id, snapshot, valid, false))
  }
  async control(id: string, action: Control, turn?: number): Promise<boolean> {
    if (this.closed || !this.sync().enabled || !this.visible(id)) return false
    if (action === 'pause' && (turn === undefined || turn !== this.frames.get(id)?.turn)) return false
    if (action === 'pause' || action === 'mute') {
      // 写入队列可能仍在持久化上一个检查的预留，先使其失效。
      this.stops.set(id, (this.stops.get(id) ?? 0) + 1)
      if (this.jobs.get(id)?.purpose === 'observation') this.cancel(id)
    }
    const valid = this.guard(id, true)
    if (action === 'manual') {
      // 只在明确点击后重建最近一次请求。手动观察包含最后一条回答，短任务也可使用。
      const snapshot = await this.ports.current?.(id) ?? this.snapshots.get(id)
      if (!snapshot || !valid() || (turn !== undefined && snapshot.turn !== turn)) return false
      return this.enqueue(async () => {
        const frame = this.frames.get(id)
        if (!valid() || (frame && (frame.turn !== snapshot.turn || frame.step > snapshot.step))) return false
        this.track(id, snapshot)
        this.snapshots.set(id, snapshot)
        this.scheduleExpiry(id)
        return this.observe(id, snapshot, valid, true)
      })
    }
    return this.enqueue(async () => {
      if (!valid() || (action === 'pause' && (turn === undefined || turn !== this.frames.get(id)?.turn))) return false
      const controls = (this.state.controls ?? []).filter(item => item.id !== id)
      if (action === 'mute') controls.push({ id, muted: true })
      if (action === 'pause') controls.push({ id, pausedTurn: turn })
      await this.commit({ ...this.state, controls })
      return true
    })
  }

  private async observe(id: string, snapshot: Snapshot, valid: () => boolean, manual: boolean): Promise<boolean> {
    if (!valid()) return false
    const settings = this.ports.settings()
    const { turn, step, options } = snapshot
    const observation = this.observation(id, turn)
    const session = this.session(id)
    if (this.frames.get(id)?.turn !== turn || this.jobs.has(id) || session.view || reachedLimit(settings, observation)) return false
    const control = this.state.controls?.find(item => item.id === id)
    if (control?.muted || control?.pausedTurn === turn) return false
    const checks = observation?.checks ?? 0
    const scope = this.scope(id)
    if (!manual) {
      if (settings.schedule === 'manual' || step <= 1) return false
      if (settings.schedule === 'adaptive' ? step < dueStep(settings, observation) : (step - 1) % settings.checkEvery !== 0) return false
      if (observation?.lastStep === step) return false
      const skip = scope.id === 'global' ? this.state.skip : session.skip ?? 0
      if (skip > 0) {
        // 已跳过的机会也消耗一个间隔，不能在下一步或同一步重试时连续扣减。
        const next = this.updateObservation({ ...observation, id, turn, checks, lastStep: step })
        if (scope.id === 'global') await this.commit({ ...next, skip: skip - 1 })
        else await this.commit(replaceSession(next, { ...session, skip: skip - 1 }, this.ports.now()))
        return false
      }
    }
    const before = this.state
    const reserved: Observation = { ...observation, id, turn, checks: checks + 1,
      manual: (observation?.manual ?? 0) + Number(manual), lastStep: manual ? observation?.lastStep : step }
    await this.commit(replaceSession(this.updateObservation(reserved), { ...session, askedTurn: turn }, this.ports.now()))
    if (!valid() || this.frames.get(id)?.turn !== turn) {
      // 队列内没有其他写入。尚未发送时撤回预留，已发出的请求仍照常计数。
      await this.commit(before)
      return false
    }
    const language = this.language(id, settings)
    const topics = history(this.state, scope.id)
    this.start(id, options, observerPrompt(topics.seen, topics.known, language), settings, 'observation', turn, async (text, usage) => {
      const proposal = parseProposal(text)
      const current = this.session(id)
      const row = this.observation(id, turn)
      if (!row || current.view) return
      const latest = history(this.state, scope.id)
      const duplicate = proposal.kind === 'line' && [...latest.seen, ...latest.known].some(line => topicKey(line) === topicKey(proposal.line))
      if (proposal.kind !== 'line' || duplicate) {
        usage.result = duplicate ? 'duplicate' : proposal.kind === 'none' ? 'none' : 'invalid'
        const emptyStreak = manual ? row.emptyStreak : usage.result === 'invalid' ? 0 : (row.emptyStreak ?? 0) + 1
        await this.commit(this.updateObservation({ ...row, emptyStreak, usage: { ...usage } }))
        return
      }
      const reference = locateSource(options.messages, proposal.quote, message => this.ports.frame?.(id, message))
      usage.result = 'offered'
      const next = record(this.updateObservation({ ...row, reminders: (row.reminders ?? 0) + 1,
        emptyStreak: manual ? row.emptyStreak : 0, usage: { ...usage } }), scope, 'seen', proposal.line)
      const view: View = { id: randomUUID(), kind: 'offer', line: proposal.line, tag: proposal.tag,
        explanation: proposal.explanation, shownAt: this.ports.now(), promptsSurvived: 0, expanded: false,
        language, turn, step, reference, scope: scope.id }
      const offered = { ...current, offeredTurn: turn, view }
      await this.commit(replaceSession(next, remember(offered, view), this.ports.now()))
    })
    return true
  }

  private start(id: string, snapshot: GenerateOptions, prompt: string, settings: Settings,
    purpose: Job['purpose'], turn: number, accept: (text: string, usage: Usage) => Promise<void>, failure?: () => Promise<void>): void {
    const usage = { ...this.observation(id, turn)?.usage ?? emptyUsage() }
    if (purpose === 'observation') { usage.lastAt = this.ports.now(); delete usage.result }
    else usage.explanations++
    const job: Job = { controller: new AbortController(), token: this.settingsKey, language: this.language(id, settings),
      purpose, usage, turn, done: Promise.resolve() }
    this.jobs.set(id, job)
    const timeout = setTimeout(() => job.controller.abort(new Error('观察模型响应超时。')), 120_000)
    timeout.unref()
    const meter: Meter = event => {
      if (event === 'start') {
        // 工具拒绝后可能再请求一次，第二次仍需核对配置和租期。
        this.sync()
        this.visible(id)
        job.controller.signal.throwIfAborted()
      }
      if (this.jobs.get(id) !== job) return
      if (event === 'start') usage.generations++
      else {
        usage.reported++
        usage.input += event.inputTokens
        usage.output += event.outputTokens
      }
    }
    job.done = abortable(job.controller.signal, () => this.ports.generate(snapshot, prompt, settings, job.controller.signal, meter))
      .finally(() => clearTimeout(timeout))
      .then(text => this.enqueue(async () => {
        this.sync()
        const visible = this.visible(id)
        if (this.closed || job.controller.signal.aborted || this.jobs.get(id) !== job || job.token !== this.settingsKey
          || job.language !== this.language(id) || !visible) return
        await accept(text, usage)
        if (purpose === 'explanation') await this.saveUsage(id, job)
      }))
      .catch(error => this.enqueue(async () => {
        if (this.closed || this.jobs.get(id) !== job) return
        this.ports.error(error)
        if (purpose === 'observation') usage.result = 'error'
        await failure?.()
        await this.saveUsage(id, job)
      }))
      .finally(() => {
        if (this.jobs.get(id) === job) this.jobs.delete(id)
      })
      .catch(error => this.ports.error(error))
  }

  private source(id: string, view: View): GenerateOptions | undefined {
    const snapshot = this.snapshots.get(id)
    return snapshot && snapshot.turn === (view.turn ?? this.session(id).offeredTurn) ? snapshot.options : undefined
  }
  private reusable(id: string, view: View): boolean {
    return !!view.explanation && (!view.language || view.language === this.language(id)) && parseExplanation(view.explanation).length > 0
  }
  read(id: string) {
    return this.enqueue(async () => {
      const settings = this.sync()
      let session = this.session(id)
      if (session.view?.kind === 'explaining' && !this.jobs.has(id)) {
        session = { ...session, view: interrupted(session.view) }
        await this.put(session)
      }
      if (session.view?.kind === 'asked' && (session.view.expiresAt ?? 0) <= this.ports.now()) {
        this.clearFeedback(id)
        session = { ...session, view: undefined }
        await this.put(session)
      }
      return { enabled: settings.enabled, pollIntervalMs: settings.pollIntervalMs,
        ...(settings.enabled ? { status: this.status(id), historyCount: session.history?.length ?? 0,
          later: session.later?.map(({ id, line }) => ({ id, line })) } : {}),
        ...(settings.enabled && session.view ? { view: session.view,
          canExplain: session.view.kind === 'explained' || !!this.source(id, session.view) || this.reusable(id, session.view) } : {}) }
    })
  }

  evidence(id: string, viewId: string): Promise<string | undefined> {
    return this.enqueue(async () => {
      const session = this.session(id)
      const view = session.view?.id === viewId ? session.view : session.history?.find(item => item.id === viewId)
      if (this.closed || !this.sync().enabled || !view?.reference || view.id !== viewId) return
      const source = session.view?.id === view.id ? this.source(id, session.view)?.messages : undefined
      return excerpt(this.ports.messages?.(id) ?? source ?? [], view.reference)
    })
  }
  history(id: string): Promise<HistoryEntry[]> {
    return this.enqueue(async () => structuredClone(this.session(id).history ?? []))
  }

  scopes(): Promise<Scope[]> {
    return this.enqueue(async () => (this.state.scopes ?? []).map(({ id, label }) => ({ id, label })))
  }
  topics(scope = 'global'): Promise<Topics> {
    return this.enqueue(async () => structuredClone(lists(this.state, scope)))
  }
  clearTopics(list: TopicList, scope = 'global'): Promise<Topics> {
    return this.changeTopics(scope, topics => ({ ...topics, [list]: [] }))
  }
  forget(scope: string, line: string): Promise<Topics> {
    const keep = (item: string) => topicKey(item) !== topicKey(line)
    return this.changeTopics(scope, topics => ({ seen: topics.seen.filter(keep), known: topics.known.filter(keep) }))
  }
  private changeTopics(scope: string, update: (topics: Topics) => Topics): Promise<Topics> {
    return this.enqueue(async () => {
      if (this.closed) throw new Error('插件已卸载。')
      const label = this.state.scopes?.find(item => item.id === scope)?.label ?? ''
      const topics = update(lists(this.state, scope))
      await this.commit(replaceLists(this.state, { id: scope, label }, topics))
      // 撤回使用旧主题记录的观察请求，避免迟到结果重新写回刚清空的列表。
      for (const [id, job] of this.jobs) if (job.purpose === 'observation' && (scope === 'shared' || this.scope(id).id === scope)) this.cancel(id)
      return structuredClone(topics)
    })
  }

  private async interact(session: SessionState, state = this.state): Promise<void> {
    const next = this.scope(session.id).id === 'global' ? { ...state, ignored: 0, skip: 0 } : state
    await this.commit(replaceSession(next, { ...session, ignored: 0, skip: 0 }, this.ports.now()))
  }

  private async explain(session: SessionState, view: View, settings: Settings, style?: ExplanationStyle): Promise<boolean> {
    const id = session.id
    if (style ? view.kind !== 'explained' : !['offer', 'failed'].includes(view.kind)) return false
    if (!style && this.reusable(id, view)) {
      await this.interact({ ...session, view: { ...view, kind: 'explained', expanded: true } })
      return true
    }
    const snapshot = this.source(id, view)
    const valid = this.guard(id)
    if (!snapshot || !valid() || this.jobs.has(id)) return false
    const language = this.language(id, settings)
    const turn = this.snapshots.get(id)!.turn
    await this.interact({ ...session, view: { ...view, kind: 'explaining', expanded: true, styleFailed: false, rephrasing: !!style } })
    if (!valid() || !this.source(id, view)) {
      await this.put(session)
      return false
    }
    this.start(id, snapshot, explanationPrompt(view.line, language, style), settings, 'explanation', turn, async text => {
      text = limitExplanation(text)
      if (!parseExplanation(text).length) throw new Error('观察模型没有提供可用解释。')
      const current = this.session(id)
      if (current.view?.id === view.id) await this.put({ ...current, view: {
        ...view, kind: 'explained', explanation: text, expanded: true, language, style, styleFailed: false,
      } })
    }, async () => {
      const current = this.session(id)
      if (current.view?.id === view.id) await this.put({ ...current, view: {
        ...view, kind: style ? 'explained' : 'failed', expanded: true, styleFailed: !!style,
      } })
    })
    return true
  }

  action(id: string, viewId: string, action: Action): Promise<boolean> {
    return this.enqueue(async () => {
      const settings = this.sync()
      const session = this.session(id)
      const view = session.view
      if (this.closed || !settings.enabled) return false
      if (action === 'restore' || action === 'remove') {
        const saved = session.later?.find(item => item.id === viewId)
        if (!saved || (action === 'restore' && (view || this.jobs.has(id)))) return false
        const later = session.later!.filter(item => item.id !== viewId)
        await this.put({ ...session, later, view: action === 'restore' ? { ...saved, reopened: true } : view })
        return true
      }
      if (!view || view.id !== viewId) return false
      if (view.kind === 'asked' && (view.expiresAt ?? 0) <= this.ports.now()) {
        this.clearFeedback(id)
        await this.put({ ...session, view: undefined })
        return false
      }
      if (action === 'expand') return this.explain(session, view, settings)
      if (action === 'simple' || action === 'example' || action === 'deeper') return this.explain(session, view, settings, action)
      if (action === 'later' || action === 'dismiss') {
        if (view.kind === 'asked') return false
        this.cancel(id)
        if (action === 'later') {
          await this.interact(archive(session, view))
        } else {
          const asked: View = { ...view, kind: 'asked', shownAt: this.ports.now(), expiresAt: this.ports.now() + 20_000 }
          await this.interact({ ...session, view: asked })
          this.armFeedback(id, asked)
        }
        return true
      }
      if (['helpful', 'irrelevant', 'unclear'].includes(action) && view.kind !== 'asked') return false
      if (action === 'irrelevant' && view.expanded) return false
      if ((action === 'known' || action === 'share') && !['offer', 'explained'].includes(view.kind)) return false
      if ((action === 'chat' || action === 'chat-confirm') && !['explained', 'offer', 'failed'].includes(view.kind)) return false
      if (action === 'chat') return true
      // 讨论、评价和理解是独立行为。切换范围后仍按提醒产生时的范围记录。
      const scope = this.scope(id)
      const origin = view.scope && view.scope !== scope.id
        ? { id: view.scope, label: this.state.scopes?.find(item => item.id === view.scope)?.label ?? view.scope.slice(0, 6) } : scope
      const next = action === 'known' ? record(this.state, origin, 'known', view.line)
        : action === 'share' ? record(this.state, { id: 'shared', label: '' }, 'known', view.line) : this.state
      this.cancel(id)
      this.clearFeedback(id)
      await this.interact({ ...session, view: undefined }, next)
      return true
    })
  }

  endSession(id: string): void {
    this.dropPresence(id)
    this.frames.delete(id)
    this.clearFeedback(id)
    void this.enqueue(async () => {
      if (this.closed) return
      const session = this.session(id)
      const next = { ...this.state, observations: this.state.observations!.filter(item => item.id !== id),
        controls: this.state.controls?.filter(item => item.id !== id) }
      if (session.view || session.history !== undefined || session.offeredTurn !== undefined || session.observationTurn !== undefined) {
        await this.commit(replaceSession(next, { ...session, view: undefined, history: undefined, offeredTurn: undefined,
          observationTurn: undefined, observationChecks: undefined }, this.ports.now()))
      } else if (next.observations.length !== this.state.observations!.length || next.controls?.length !== this.state.controls?.length) await this.commit(next)
    })
  }

  async settled(): Promise<void> { await this.tail }
  async dispose(): Promise<void> {
    this.closed = true
    const jobs = [...this.jobs.values()]
    for (const id of this.jobs.keys()) this.cancel(id)
    for (const id of this.feedback.keys()) this.clearFeedback(id)
    for (const id of this.leases.keys()) this.dropPresence(id)
    await Promise.allSettled(jobs.map(job => job.done))
    await this.tail
    this.snapshots.clear()
    this.frames.clear()
    this.presence.clear()
  }
}

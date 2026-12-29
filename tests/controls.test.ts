import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createUserMessage, createToolResultMessage, createAssistantMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { defaults, type Settings } from '../src/core/config.js'
import { emptyState, stateSchema, type State } from '../src/core/state.js'
import { Engine, type Ports } from '../src/host/engine.js'
import { excerpt, locateSource } from '../src/host/references.js'
import { workspace } from '../src/host/topics.js'

const note = 'learn: 已经提交的订单不会回滚。\ntag: Heads up\nsource: 已提交 37 行\nexplain: 已经写入数据库。'
const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '帮我批量导入订单。' }] })
const callId = ToolCallId('import')
const assistant = createAssistantMessage({ source: { provider: 'mock', model: 'a' }, content: [
  { type: 'reasoning', text: '内部推理内容' }, { type: 'tool-call', id: callId, name: 'importOrders', arguments: '{}' },
] })
const result = createToolResultMessage({ callId, isError: false, content: [{ type: 'text', text: '已提交 37 行，第 38 行失败。' }] })
const request: GenerateOptions = { provider: 'mock', model: 'a', messages: [user, assistant, result] }
function setup(settings: Partial<Settings> = {}, replies: string[] = [], initial = emptyState(), ports: Partial<Ports> = {}) {
  let saved = initial
  const prompts: string[] = []
  const engine = new Engine(initial, {
    now: Date.now, settings: () => ({ ...defaults, ...settings }),
    save: async next => { saved = stateSchema.parse(next) }, error: vi.fn(),
    workspace: id => workspace(id, id === 'other' ? 'D:/example/project-b' : 'D:/example/project-a'),
    frame: () => ({ turn: 1, step: 3 }),
    generate: async (_, prompt, _s, _a, meter) => {
      prompts.push(prompt)
      meter('start')
      meter({ inputTokens: 40, outputTokens: 5 })
      return replies.shift() ?? 'learn: none'
    },
    ...ports,
  })
  onTestFinished(() => engine.dispose())
  for (const id of ['s', 'other', 'same']) engine.presenceUpdate(id, 'c', true, 'zh-CN')
  const flush = async () => { await engine.settled(); await new Promise(r => setImmediate(r)); await engine.settled() }
  const read = (id = 's') => engine.read(id)
  const step = async (step: number, turn = 1, id = 's') => { engine.capture(id, turn, step, request); await flush(); return read(id) }
  return { engine, step, flush, read, state: () => saved, prompts }
}

describe('每轮提醒次数上限', () => {
  const second = 'learn: 订单表中没有去重约束。'
  const third = 'learn: 导入进度保存在本机。'
  it('只计新提醒，等待当前卡片处理后才继续，手动与自动共享上限', async () => {
    const f = setup({ maxRemindersPerTurn: 2 }, [note, 'learn: none', note, '格式错误', second, third])
    const first = (await f.step(7)).view!
    expect((await f.step(13)).status).toMatchObject({ reason: 'active', checks: 1, reminders: 1, canManual: false })
    expect(await f.engine.control('s', 'manual')).toBe(false)
    await f.engine.action('s', first.id, 'later')
    await f.engine.action('s', first.id, 'restore')
    await f.engine.action('s', first.id, 'expand')
    await f.engine.action('s', first.id, 'known')
    expect((await f.read()).status).toMatchObject({ reason: 'ready', reminders: 1, next: 19, canManual: true })
    for (const step of [19, 25, 31]) expect((await f.step(step)).status?.reminders).toBe(1)
    expect(await f.engine.control('s', 'manual')).toBe(true)
    await f.flush()
    const another = (await f.read()).view!
    expect(another.line).toBe('订单表中没有去重约束。')
    await f.engine.action('s', another.id, 'known')
    expect((await f.step(37)).status).toMatchObject({ reason: 'offered', checks: 5, manual: 1, reminders: 2,
      maxRemindersPerTurn: 2, maxChecksPerTurn: 0, canManual: false })
    expect(await f.engine.control('s', 'manual')).toBe(false)
    expect(f.prompts).toHaveLength(5)
    expect((await f.step(7, 2)).status).toMatchObject({ checks: 1, reminders: 1, reason: 'active' })
  })
  it('不限提醒时可连续展示，检查上限仍会阻止后续请求', async () => {
    const f = setup({ maxRemindersPerTurn: 0, maxChecksPerTurn: 3 }, [note, second, third])
    for (const step of [7, 13, 19]) {
      const view = (await f.step(step)).view!
      await f.engine.action('s', view.id, 'known')
    }
    expect((await f.step(25)).status).toMatchObject({ reason: 'limit', checks: 3, reminders: 3,
      maxRemindersPerTurn: 0, maxChecksPerTurn: 3, canManual: false })
    expect(await f.engine.control('s', 'manual')).toBe(false)
    expect(f.prompts).toHaveLength(3)
  })
  it('本轮改限即时生效，重载保持累计值，其他会话独立计数', async () => {
    const config = { maxRemindersPerTurn: 1 }
    const f = setup(config, [note, second])
    const first = (await f.step(7)).view!
    await f.engine.action('s', first.id, 'known')
    expect((await f.step(13)).status?.reason).toBe('offered')
    config.maxRemindersPerTurn = 0
    expect((await f.read()).status?.canManual).toBe(true)
    const another = (await f.step(19)).view!
    await f.engine.action('s', another.id, 'known')
    config.maxRemindersPerTurn = 1
    expect((await f.read()).status).toMatchObject({ reason: 'offered', reminders: 2 })
    const restored = setup({ maxRemindersPerTurn: 2 }, [third], f.state())
    expect((await restored.step(25)).status).toMatchObject({ reason: 'offered', reminders: 2, checks: 2 })
    expect((await restored.step(7, 1, 'other')).status).toMatchObject({ reason: 'active', reminders: 1 })
  })
  it('旧版展示标记折算成一条，不与会话标记重复计数', async () => {
    for (const old of [
      { sessions: [{ id: 's', offeredTurn: 1 }] },
      { observations: [{ id: 's', turn: 1, checks: 2, offered: true }] },
      { sessions: [{ id: 's', offeredTurn: 1 }], observations: [{ id: 's', turn: 1, checks: 2, offered: true }] },
    ]) {
      const f = setup({ maxRemindersPerTurn: 2 }, [note], { ...emptyState(), ...old })
      expect((await f.step(6)).status).toMatchObject({ reminders: 1, canManual: true })
      const view = (await f.step(7)).view!
      await f.engine.action('s', view.id, 'known')
      expect((await f.step(13)).status).toMatchObject({ reminders: 2, reason: 'offered' })
    }
  })
  it('智能间隔在展示新提醒后恢复基础步长', async () => {
    const f = setup({ schedule: 'adaptive', maxRemindersPerTurn: 0 }, ['learn: none', note, second])
    expect((await f.step(7)).status?.next).toBe(19)
    const first = (await f.step(19)).view!
    await f.engine.action('s', first.id, 'known')
    expect((await f.read()).status?.next).toBe(25)
    expect((await f.step(25)).status?.reminders).toBe(2)
  })
  it('反馈期间不覆盖当前卡片，超时后才显示下一条，会话销毁后不恢复旧计数', async () => {
    let now = 0
    const f = setup({ maxRemindersPerTurn: 2, presenceLeaseMs: 60_000 }, [note, second], undefined, { now: () => now })
    const first = (await f.step(7)).view!
    await f.engine.action('s', first.id, 'dismiss')
    expect((await f.step(13)).view?.kind).toBe('asked')
    expect(await f.engine.control('s', 'manual')).toBe(false)
    now += 20_001
    expect((await f.read()).status).toMatchObject({ reason: 'ready', reminders: 1 })
    expect((await f.step(19)).status).toMatchObject({ reason: 'active', reminders: 2 })
    f.engine.endSession('s')
    await f.flush()
    const fresh = setup({}, [third], f.state())
    expect((await fresh.step(1)).status).toMatchObject({ checks: 0, reminders: 0, canManual: true })
    expect((await fresh.step(7)).status?.reminders).toBe(1)
  })
  it('调低上限时不接受迟到的观察结果，恢复后并发手动请求只占一条', async () => {
    const settings = { maxRemindersPerTurn: 2 }
    const pending = Promise.withResolvers<string>()
    const generate = vi.fn().mockResolvedValueOnce(note).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(third)
    const f = setup(settings, [], undefined, { generate })
    const first = (await f.step(7)).view!
    await f.engine.action('s', first.id, 'known')
    expect((await f.step(13)).status?.reason).toBe('checking')
    settings.maxRemindersPerTurn = 1
    expect((await f.read()).status).toMatchObject({ reason: 'offered', checks: 2, reminders: 1, usage: { result: 'cancelled' } })
    pending.resolve(second)
    await f.flush()
    expect((await f.read()).view).toBeUndefined()
    settings.maxRemindersPerTurn = 2
    const attempts = await Promise.all([f.engine.control('s', 'manual'), f.engine.control('s', 'manual')])
    await f.flush()
    expect(attempts.filter(Boolean)).toHaveLength(1)
    expect((await f.read()).status).toMatchObject({ checks: 3, reminders: 2, manual: 1 })
  })
})

describe('观察策略和用量', () => {
  it('智能模式仅在无提醒后延长，跨重载且新轮重置', async () => {
    const f = setup({ schedule: 'adaptive' })
    const steps: number[] = []
    for (let n = 1; n <= 91; n++) {
      const calls = f.prompts.length
      await f.step(n)
      if (f.prompts.length > calls) steps.push(n)
    }
    expect(steps).toEqual([7, 19, 43, 91])
    const reloaded = setup({ schedule: 'adaptive' }, [], f.state())
    expect((await reloaded.step(97)).status?.next).toBe(139)
    expect((await reloaded.step(7, 2)).status?.checks).toBe(1)
    expect(reloaded.prompts).toHaveLength(1)
  })
  it('智能模式按检查机会退避，同一步重试不重复扣减或提前发送', async () => {
    const f = setup({ schedule: 'adaptive' }, [], { ...emptyState(), sessions: [{ id: 's', skip: 2 }] })
    for (const n of [7, 7, 8, 12]) {
      expect((await f.step(n)).status).toMatchObject({ reason: 'backoff', skip: 1, checks: 0, next: 13 })
    }
    expect((await f.step(13)).status).toMatchObject({ reason: 'ready', skip: 0, checks: 0, next: 19 })
    await f.step(14)
    expect(f.prompts).toHaveLength(0)
    await f.step(19)
    expect(f.prompts).toHaveLength(1)
  })
  it('视图被另 40 个会话挤出后，本轮已提醒仍生效，异常离线也主动回收快照', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const f = setup({}, [note])
      const v = (await f.step(7)).view!
      await f.engine.action('s', v.id, 'known')
      for (let i = 0; i < 40; i++) {
        const id = 'session-' + i
        f.engine.presenceUpdate(id, 'client', true)
        await f.step(7, 1, id)
      }
      expect(f.state().sessions).toHaveLength(32)
      expect(f.state().sessions.find(item => item.id === 's')).toBeUndefined()
      expect((await f.step(13)).status).toMatchObject({ reason: 'offered', checks: 1 })
      expect(f.prompts).toHaveLength(41)
      const reloaded = setup({}, [], f.state())
      expect((await reloaded.step(19)).status?.reason).toBe('offered')
      expect(reloaded.prompts).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(20_001)
      expect(vi.getTimerCount()).toBe(0)
      f.engine.presenceUpdate('session-1', 'new', true)
      expect(await f.engine.control('session-1', 'manual')).toBe(false)
    } finally { vi.useRealTimers() }
  })
  it('重载保留既有用量和上限，宿主同步新轮后归零', async () => {
    const f = setup()
    await f.step(7)
    const reloaded = setup({ maxChecksPerTurn: 1 }, [], f.state())
    expect((await reloaded.read()).status).toMatchObject({ checks: 1, usage: { generations: 1 } })
    reloaded.engine.track('s', { turn: 1, step: 9 })
    expect((await reloaded.read()).status).toMatchObject({ checks: 1, reason: 'limit', canManual: false })
    expect((await reloaded.step(1, 2)).status).toMatchObject({ checks: 0, reason: 'ready' })
  })
  it('无响应的请求两分钟超时，继续心跳时仍能获得新机会', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const generate = vi.fn().mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce(note)
      const f = setup({}, [], undefined, { generate })
      await f.step(7)
      for (let i = 0; i < 12; i++) {
        f.engine.presenceUpdate('s', 'c', true)
        await vi.advanceTimersByTimeAsync(10_000)
      }
      await f.flush()
      expect((await f.read()).status).toMatchObject({ reason: 'ready', checks: 1, usage: { result: 'error' } })
      expect((await f.step(13)).view?.line).toBe('已经提交的订单不会回滚。')
      await f.engine.dispose()
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
  it('短会话从首步手动观察，自动与手动共用上限，缺少上下文不发请求', async () => {
    const f = setup({ maxChecksPerTurn: 1 })
    expect(await f.engine.control('s', 'manual')).toBe(false)
    await f.step(1)
    expect(await f.engine.control('s', 'manual', 1)).toBe(true)
    await f.flush()
    expect((await f.step(7)).status).toMatchObject({ checks: 1, manual: 1, reason: 'limit',
      usage: { generations: 1, reported: 1, result: 'none', input: 40, output: 5 } })
    expect(await f.engine.control('s', 'manual', 1)).toBe(false)
    expect(f.prompts).toHaveLength(1)
  })
  it('仅手动模式不会自动检查，可按需使用更新后的主会话内容', async () => {
    const current = vi.fn(async () => ({ turn: 1, step: 8, options: request }))
    const f = setup({ schedule: 'manual' }, [note], undefined, { current })
    await f.step(7)
    expect(f.prompts).toHaveLength(0)
    expect(await f.engine.control('s', 'manual')).toBe(true)
    await f.flush()
    expect((await f.read()).view?.step).toBe(8)
    expect(current).toHaveBeenCalledTimes(1)
  })
  it('暂停仅限本轮、静默跨轮、恢复不影响其他会话', async () => {
    const f = setup()
    await f.step(1)
    expect(await f.engine.control('s', 'pause', 1)).toBe(true)
    expect((await f.step(7)).status?.reason).toBe('paused')
    expect((await f.step(7, 1, 'other')).status?.checks).toBe(1)
    expect((await f.step(7, 2)).status?.checks).toBe(1)
    expect(await f.engine.control('s', 'pause', 1)).toBe(false)
    expect(await f.engine.control('s', 'mute')).toBe(true)
    expect((await f.step(7, 3)).status?.reason).toBe('muted')
    const reloaded = setup({}, [], f.state())
    expect((await reloaded.step(13, 3)).status?.reason).toBe('muted')
    await reloaded.engine.control('s', 'resume')
    expect((await reloaded.step(19, 3)).status?.checks).toBe(1)
  })
  it('切换观察模型后，首次独立查询和并发查询都包含取消计量', async () => {
    const settings: Partial<Settings> = {}
    const pending = Promise.withResolvers<string>()
    const f = setup(settings, [], undefined, {
      generate: async (_request, _prompt, _settings, _signal, meter) => {
        meter('start')
        meter({ inputTokens: 40, outputTokens: 5 })
        return pending.promise
      },
    })
    expect((await f.step(7)).status?.reason).toBe('checking')
    Object.assign(settings, { modelMode: 'custom', provider: 'other', model: 'other' })
    const [first, concurrent] = await Promise.all([f.read(), f.read()])
    const expected = { checks: 1, reason: 'ready', usage: {
      generations: 1, result: 'cancelled', reported: 1, input: 40, output: 5,
    } }
    expect(first.status).toMatchObject(expected)
    expect(concurrent.status).toMatchObject(expected)
    pending.resolve(note)
    await f.flush()
    expect((await f.read()).view).toBeUndefined()
    expect(f.state().observations?.[0]?.usage).toEqual(first.status?.usage)
    expect((await f.step(1, 2)).status).toMatchObject({ checks: 0, usage: { generations: 0 } })
  })
  it('同时取消两个会话的观察，已排队的查询各自保留已报告或缺失的用量', async () => {
    const settings: Partial<Settings> = { modelMode: 'custom', provider: 'mock', model: 'a' }
    const pending = Promise.withResolvers<string>()
    const f = setup(settings, [], undefined, {
      generate: async (snapshot, _prompt, _settings, _signal, meter) => {
        meter('start')
        if (snapshot.model === request.model) meter({ inputTokens: 12, outputTokens: 3 })
        return pending.promise
      },
    })
    await f.step(7)
    f.engine.capture('other', 1, 7, { ...request, model: 'b' })
    await f.flush()
    const reads = [f.read(), f.read('other')]
    settings.model = 'b'
    f.engine.presenceUpdate('s', 'c', true, 'zh-CN')
    const [first, second] = await Promise.all(reads)
    expect(first.status?.usage).toMatchObject({ generations: 1, result: 'cancelled', reported: 1, input: 12, output: 3 })
    expect(second.status?.usage).toMatchObject({ generations: 1, result: 'cancelled', reported: 0, input: 0, output: 0 })
    pending.resolve(note)
    await f.flush()
    expect((await f.read()).status?.usage).toEqual(first.status?.usage)
    expect((await f.read('other')).status?.usage).toEqual(second.status?.usage)
  })
  it('静默取消在途检查，迟到数据不入库', async () => {
    const gate = Promise.withResolvers<string>()
    const f = setup({}, [], undefined, { generate: () => gate.promise })
    await f.step(7)
    await f.engine.control('s', 'mute')
    gate.resolve(note)
    await f.flush()
    expect((await f.read()).view).toBeUndefined()
    expect((await f.read()).status?.usage.result).toBe('cancelled')
  })
})

describe('来源定位、稍后看和解释', () => {
  it('只保存可回查的位置，工具名、来源步骤与观察步骤分开，原文变化时拒绝展示', async () => {
    let messages = request.messages
    const f = setup({}, [note], undefined, { messages: () => messages })
    const view = (await f.step(7)).view!
    expect(view.reference).toMatchObject({ tool: 'importOrders', role: 'tool', step: 3 })
    expect(view.step).toBe(7)
    expect(JSON.stringify(f.state())).not.toContain('已提交 37 行')
    expect(await f.engine.evidence('s', view.id)).toBe('已提交 37 行')
    messages = [user]
    expect(await f.engine.evidence('s', view.id)).toBeUndefined()
  })
  it('不匹配、不唯一、推理及敏感内容均不提供原文', () => {
    expect(locateSource(request.messages, '不存在的原句')).toBeUndefined()
    expect(locateSource(request.messages, '内部推理内容')).toBeUndefined()
    expect(locateSource([...request.messages, user], '帮我批量导入订单')).toBeUndefined()
    const key = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'password: demo' }] })
    expect(locateSource([key], 'password: demo')).toBeUndefined()
    expect(locateSource([key], 'demo')).toBeUndefined()
    const twice = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '已经提交，已经提交。' }] })
    expect(locateSource([twice], '已经提交')).toBeUndefined()
    const ref = locateSource([user], '批量导入订单')!
    expect(excerpt([user], { ...ref, digest: 'changed' })).toBeUndefined()
  })
  it('稍后看保留原文、不算忽略、不能覆盖当前提醒，重载可恢复或移除', async () => {
    const f = setup({}, [note, 'learn: 另一条提醒。'])
    const view = (await f.step(7)).view!
    await f.engine.action('s', view.id, 'later')
    expect((await f.read()).later).toEqual([{ id: view.id, line: view.line }])
    expect((await f.step(13)).status?.reason).toBe('offered')
    const other = (await f.step(7, 2)).view!
    expect(await f.engine.action('s', view.id, 'restore')).toBe(false)
    await f.engine.action('s', other.id, 'known')
    const restored = setup({}, [], f.state())
    expect(await restored.engine.action('s', view.id, 'restore')).toBe(true)
    expect((await restored.read()).view?.line).toBe(view.line)
    await restored.engine.action('s', view.id, 'later')
    expect(await restored.engine.action('s', view.id, 'remove')).toBe(true)
    expect((await restored.read()).later).toEqual([])
  })
  it('重述中重载或主动收纳，恢复时仍显示原解释', async () => {
    const pending = Promise.withResolvers<string>()
    const generate = vi.fn().mockResolvedValueOnce(note).mockReturnValueOnce(pending.promise)
    const f = setup({}, [], undefined, { generate })
    const id = (await f.step(7)).view!.id
    await f.engine.action('s', id, 'expand')
    await f.engine.action('s', id, 'simple')
    const reloaded = setup({}, [], f.state())
    expect((await reloaded.read()).view).toMatchObject({ kind: 'explained', styleFailed: true, explanation: '已经写入数据库。' })
    await f.engine.action('s', id, 'later')
    pending.resolve('迟到的内容')
    await f.flush()
    await f.engine.action('s', id, 'restore')
    expect((await f.read()).view).toMatchObject({ kind: 'explained', explanation: '已经写入数据库。' })
  })
  it('三种重述均由用户选择，失败保留最近解释并分别计量', async () => {
    const f = setup({}, [note, '短句说明', '一个例子', ''])
    const id = (await f.step(7)).view!.id
    await f.engine.action('s', id, 'expand')
    for (const style of ['simple', 'example', 'deeper'] as const) {
      expect(await f.engine.action('s', id, style)).toBe(true)
      await f.flush()
    }
    expect(f.prompts[1]).toContain('通俗')
    expect(f.prompts[2]).toContain('例子')
    expect(f.prompts[3]).toContain('深入')
    expect((await f.read()).view).toMatchObject({ kind: 'explained', explanation: '一个例子', styleFailed: true })
    expect((await f.read()).status?.usage).toMatchObject({ generations: 4, explanations: 3, reported: 4, input: 160 })
  })
})

describe('工作区主题隔离', () => {
  it('同一工作区去重，其他工作区和旧版主题不混入提示词', async () => {
    const f = setup({}, [note, note, note], { ...emptyState(), seen: ['旧记录。'] })
    const v = (await f.step(7)).view!
    await f.engine.action('s', v.id, 'known')
    expect((await f.step(7, 1, 'same')).view).toBeUndefined()
    expect((await f.step(7, 1, 'other')).view?.line).toBe(v.line)
    expect(f.prompts[1]?.split(v.line)).toHaveLength(2)
    expect(f.prompts[2]).not.toContain(v.line)
    expect(f.prompts.join('')).not.toContain('旧记录。')
    expect((await f.engine.topics()).seen).toEqual(['旧记录。'])
    expect((await f.engine.scopes()).length).toBe(2)
    expect(await f.engine.forget(v.scope!, v.line)).toEqual({ seen: [], known: [] })
    expect((await f.engine.scopes()).length).toBe(1)
  })
  it('明确共享后其他工作区可用，路径按平台归一，无目录时会话隔离', async () => {
    const f = setup({}, [note, note])
    const v = (await f.step(7)).view!
    await f.engine.action('s', v.id, 'share')
    expect((await f.step(7, 1, 'other')).view).toBeUndefined()
    expect(f.prompts[1]).toContain(v.line)
    expect((await f.engine.topics('shared')).known).toEqual([v.line])
    expect(workspace('s', 'C:/Example/').id).toBe(workspace('x', 'c:/example').id)
    expect(workspace('s').id).not.toBe(workspace('other').id)
  })
})

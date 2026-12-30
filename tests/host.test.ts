import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { registerTestAgent, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import LlmRuntime, { LlmAdapter, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId, buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { Session, SessionStore } from '@deepseek-ai/dsh-session-store'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { defaults, type Settings } from '../src/core/config.js'
import { emptyState } from '../src/core/state.js'
import { apply } from '../src/host/index.js'

function makeSession(ctx: Context, id: string, meta?: { origin?: 'subagent' }) {
  const sessionId = SessionId(id)
  const log = checkSessionLog(sessionId, buildSessionHeader(sessionId, meta), undefined, undefined, 'snapshot')
  return Session.fromData(new ArraySessionData(log, ctx.sessionData), { mode: 'create' })
}

async function fixture(pending = false, settings: Partial<Settings> = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  let state = emptyState()
  const close = vi.fn(async () => {})
  ctx.provide('storageDomain', { open: async () => ({
    global: { get: () => state, set: async next => { state = structuredClone(next) } }, close,
  }) } as never)
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  ctx.provide('connection', { fetch: { register: value => { routes.set(value.path, value.fetch); return () => routes.delete(value.path) } } } as never)
  const agents = await Promise.all(['main', 'child'].map(async id => {
    const session = makeSession(ctx, id, id === 'child' ? { origin: 'subagent' } : undefined)
    const agent = { id: session.id, session, ctx, options: {}, status: 'idle', inbox: unsupportedInbox(),
      model: unsupportedModel(), wake() {}, send() {}, followup() {}, steer() {}, inject() {}, cancel() {},
      runMaintenance: task => task(new AbortController().signal), whenIdle: async () => {},
    } as unknown as Agent
    await registerTestAgent(ctx, agent)
    return agent
  }))
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const requests: { observer: boolean; initiator?: string }[] = []
  const prompts: string[] = []
  class Adapter extends LlmAdapter {
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      const observer = options.messages.length > 1
      requests.push({ observer, initiator: ctx.agents.currentInitiator()?.id })
      if (observer) prompts.push(options.messages.at(-1)!.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))
      if (observer && pending) await gate
      yield { type: 'text-delta', index: 0, text: observer ? 'learn: A useful host observation.\nsource: test task\nexplain: A relevant consequence.' : 'done' }
      yield { type: 'usage', usage: { inputTokens: 15, outputTokens: 7 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['test'], new Adapter())
  const load = () => ctx.plugin({ name: 'ysk-test', inject: ['llm', 'agents', 'storageDomain'],
    apply: child => apply(child, { get: () => ({ ...defaults, enabled: true, ...settings }) } as never),
  })
  const fiber = await load()
  const api = async (input: unknown, headers = { 'content-type': 'application/json' }, path = '/api/dsh-fyi') => routes.get(path)!(new Request(`http://host${path}`, {
    method: 'POST', headers, body: typeof input === 'string' ? input : JSON.stringify(input),
  }))
  const read = async () => (await api({ sessionId: 'main' })).json()
  const history = async (input: unknown) => api(input, { 'content-type': 'application/json' }, '/api/dsh-fyi/history')
  const topics = async (input: unknown = { action: 'read' }) => api(input, { 'content-type': 'application/json' }, '/api/dsh-fyi/topics')
  const flush = async () => { await read(); await new Promise(resolve => setTimeout(resolve, 0)); await read() }
  const run = async (agent: Agent, step: number) => {
    const event = agent.session.append('step/start', { turn: 1, step })
    ctx.emit('session/event', agent.session, event)
    if (!agent.session.deriveMessages().length) {
      const message = createUserMessage({ content: [{ type: 'text', text: 'test task' }], source: { kind: 'user' } })
      const event = agent.session.append('user/message', message, { surfaceOp: 'append' })
      ctx.emit('session/event', agent.session, event)
      const header = agent.session.append('request/header', { header: { config: { provider: 'test', model: 'test' } }, reason: 'initial' })
      ctx.emit('session/event', agent.session, header)
    }
    // 模拟由另一份 SDK 标记的 LOOP，请求无本模块标记，但共享宿主会话消息身份。
    const options = Object.freeze({ provider: 'test', model: 'test', sessionId: agent.id,
      messages: Object.freeze(agent.session.deriveMessages()),
    }) as GenerateOptions
    await ctx.agents.withInitiator(agent, async () => { for await (const _ of ctx.llm.stream(options)) {} })
  }
  return { ctx, fiber, load, agents, api, history, topics, read, run, requests, prompts, release, flush, close, state: () => state }
}

describe('Host 原生事件和接口', () => {
  it('全局主题接口不依赖当前会话；分别清空并保留当前提醒', async () => {
    const f = await fixture(false, { topicScope: 'global' })
    expect(await (await f.topics()).json()).toEqual({ seen: [], known: [] })
    await f.api({ sessionId: 'main', clientId: 'browser', visible: true })
    await f.run(f.agents[0]!, 7)
    await f.flush()
    const view = (await f.read()).view
    expect(await (await f.topics()).json()).toEqual({ seen: [view.line], known: [] })
    expect(await (await f.topics({ action: 'clear', list: 'seen' })).json()).toEqual({ seen: [], known: [] })
    expect((await f.read()).view.id).toBe(view.id)
    await f.api({ sessionId: 'main', viewId: view.id, action: 'known' })
    expect(await (await f.topics()).json()).toEqual({ seen: [], known: [view.line] })
    expect(await (await f.topics({ action: 'clear', list: 'known' })).json()).toEqual({ seen: [], known: [] })
  })
  it.each([
    {}, { action: 'clear' }, { action: 'clear', list: 'all' },
    { action: 'read', list: 'seen' }, { action: 'clear', list: 'seen', extra: true },
  ])('主题接口拒绝无效或含多余字段的操作 %j', async input => {
    const f = await fixture()
    expect((await f.topics(input)).status).toBe(400)
  })
  it('重载后按宿主步骤手动观察，核对证据、用量、重述与工作区主题', async () => {
    const f = await fixture(false, { schedule: 'manual' })
    const request = async (body: object) => (await f.api({ sessionId: 'main', ...body })).json()
    const online = { clientId: 'browser', visible: true, locale: 'zh-CN' }
    await request(online)
    await f.run(f.agents[0]!, 1)
    await f.run(f.agents[0]!, 7)
    expect(f.prompts).toHaveLength(0)
    await f.fiber.dispose()
    const second = await f.load()
    expect((await request(online)).status).toMatchObject({ turn: 1, step: 7, reason: 'manual' })
    expect((await request({ control: 'manual', turn: 1 })).accepted).toBe(true)
    await f.flush()
    const { status, view } = await f.read()
    expect(status).toMatchObject({ checks: 1, manual: 1, usage: { generations: 1, input: 15, output: 7 } })
    const viewId = view.id
    expect(await request({ viewId, action: 'source' })).toEqual({ quote: 'test task' })
    expect((await request({ viewId, action: 'expand' })).view.kind).toBe('explained')
    expect((await request({ viewId, action: 'example' })).accepted).toBe(true)
    await f.flush()
    expect((await f.read()).status.usage).toMatchObject({ generations: 2, explanations: 1, input: 30, output: 14 })
    expect((await request({ viewId, action: 'later' })).later).toHaveLength(1)
    expect((await request({ control: 'mute' })).status.muted).toBe(true)
    await second.dispose()
    await f.load()
    const restored = await request(online)
    expect(restored.status).toMatchObject({ turn: 1, step: 7, muted: true, checks: 1, manual: 1 })
    expect((await request({ control: 'resume' })).status.muted).toBe(false)
    expect((await request({ viewId, action: 'restore' })).view.style).toBe('example')
    expect((await request({ viewId, action: 'known' })).accepted).toBe(true)
    const scope = status.scope
    expect(await (await f.topics({ action: 'read', scope })).json()).toEqual({ seen: [view.line], known: [view.line] })
    expect(await (await f.topics({ action: 'forget', scope, line: view.line })).json()).toEqual({ seen: [], known: [] })
    expect(f.prompts).toHaveLength(2)
  })
  it('主循环七步触发，旁路清除发起者，慢观察不阻塞且不递归', async () => {
    const f = await fixture(true)
    await f.api({ sessionId: 'main', clientId: 'browser', visible: true })
    await f.run(f.agents[0]!, 1)
    await f.run(f.agents[0]!, 6)
    await f.flush()
    expect(f.requests.filter(request => request.observer)).toHaveLength(0)
    await f.run(f.agents[0]!, 7)
    await f.flush()
    expect(f.requests.filter(request => request.observer)).toEqual([{ observer: true, initiator: undefined }])
    expect((await f.read()).view).toBeUndefined()
    f.release()
    await f.flush()
    expect((await f.read()).view?.kind).toBe('offer')
    expect(f.requests.filter(request => request.observer)).toHaveLength(1)
  })
  it('子会话不观察，卸载撤回接口并关闭存储域', async () => {
    const f = await fixture()
    await f.api({ sessionId: 'child', clientId: 'browser', visible: true })
    await f.run(f.agents[1]!, 7)
    await f.flush()
    expect(f.requests.filter(request => request.observer)).toHaveLength(0)
    await f.fiber.dispose()
    expect(f.close).toHaveBeenCalledTimes(1)
  })
  it('提示历史按需返回，并在提醒关闭后仍可读取原句', async () => {
    const f = await fixture(false, { schedule: 'manual' })
    const online = { sessionId: 'main', clientId: 'browser', visible: true, locale: 'zh-CN' }
    await f.api(online)
    await f.run(f.agents[0]!, 1)
    expect((await f.read()).historyCount).toBe(0)
    expect(await (await f.history({ sessionId: 'main' })).json()).toEqual({ history: [] })
    const manual = await f.api({ sessionId: 'main', control: 'manual', turn: 1 })
    expect(manual.status).toBe(200)
    expect((await manual.json()).accepted).toBe(true)
    await f.flush()
    const { view } = await f.read()
    expect((await f.read()).historyCount).toBe(1)
    const listed = await f.history({ sessionId: 'main' })
    expect(listed.headers.get('cache-control')).toBe('no-store')
    expect(await listed.json()).toMatchObject({ history: [{
      id: view.id, line: view.line, tag: view.tag, explanation: view.explanation, turn: 1, step: 1,
      reference: expect.objectContaining({ role: 'user', message: expect.any(String) }),
    }] })
    const known = await f.api({ sessionId: 'main', viewId: view.id, action: 'known' })
    expect(known.status).toBe(200)
    expect((await known.json()).accepted).toBe(true)
    expect((await f.read()).view).toBeUndefined()
    expect((await f.read()).historyCount).toBe(1)
    expect(await (await f.api({ sessionId: 'main', viewId: view.id, action: 'source' })).json()).toEqual({ quote: 'test task' })
    for (const [input, status] of [
      [{ sessionId: 'main', extra: true }, 400], [{ sessionId: '' }, 400],
      [{ sessionId: 'missing' }, 404], [{ sessionId: 'child' }, 404],
    ] as const) expect((await f.history(input)).status).toBe(status)
    expect((await f.history('{')).status).toBe(400)
  })
  it.each([
    ['{', 400],
    [{ sessionId: 'main', unknown: true }, 400],
    [{ sessionId: 'main', action: 'invalid' }, 400],
    [{ sessionId: 'x'.repeat(257) }, 400],
    [{ sessionId: 'missing' }, 404],
    [{ sessionId: 'main', action: 'known' }, 400],
    [{ sessionId: 'main', locale: '' }, 400],
    [{ sessionId: 'main', locale: 'x'.repeat(65) }, 400],
    [{ sessionId: 'main', locale: 123 }, 400],
  ])('拒绝非法请求 %j', async (input, status) => {
    const f = await fixture()
    expect((await f.api(input)).status).toBe(status)
    expect(f.state().seen).toEqual([])
  })
  it.each([
    ['auto', 'zh-CN', 'zh-CN', '使用简体中文'],
    ['auto', 'en-US', 'en-US', 'Write in English.'],
    ['en-US', 'zh-CN', 'en-US', 'Write in English.'],
    ['zh-CN', 'en-US', 'zh-CN', '使用简体中文'],
  ] as const)('原生接口传递语言：设置 %s，客户端 %s，结果 %s', async (language, locale, expected, prompt) => {
    const f = await fixture(false, { language })
    expect((await f.api({ sessionId: 'main', clientId: 'browser', visible: true, locale })).status).toBe(200)
    await f.run(f.agents[0]!, 7)
    await f.flush()
    expect(f.prompts[0]).toContain(prompt)
    expect((await f.read()).view?.language).toBe(expected)
  })
  it('过期提醒ID返回 accepted false，不清空当前提醒', async () => {
    const f = await fixture()
    await f.api({ sessionId: 'main', clientId: 'browser', visible: true })
    await f.run(f.agents[0]!, 7)
    await f.flush()
    const view = (await f.read()).view
    const response = await f.api({ sessionId: 'main', action: 'known', viewId: 'stale' })
    expect(await response.json()).toMatchObject({ accepted: false, view: { id: view.id } })
  })
  it('错误内容类型和过大请求返回客户端错误', async () => {
    const f = await fixture()
    expect((await f.api({ sessionId: 'main' }, {})).status).toBe(415)
    expect((await f.api(JSON.stringify({ sessionId: 'main', padding: 'x'.repeat(8192) }))).status).toBe(413)
  })
  it('新轮次没有用户消息时，不把上轮的输入计入新提醒忽略次数', async () => {
    const f = await fixture()
    await f.api({ sessionId: 'main', clientId: 'browser', visible: true })
    await f.run(f.agents[0]!, 7)
    await f.flush()
    const session = f.agents[0]!.session
    const next = session.append('step/start', { turn: 2, step: 1 })
    f.ctx.emit('session/event', session, next)
    expect((await f.read()).view?.promptsSurvived).toBe(0)
    const input = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'new user message' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    f.ctx.emit('session/event', session, input)
    expect((await f.read()).view?.promptsSurvived).toBe(1)
  })
})

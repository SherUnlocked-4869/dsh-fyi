import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { registerTestAgent, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import LlmRuntime, { LlmAdapter, createAssistantMessage, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId, buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { Session, SessionStore } from '@deepseek-ai/dsh-session-store'
import { describe, expect, it, onTestFinished } from 'vitest'
import { defaults, type Settings } from '../src/core/config.js'
import { emptyState } from '../src/core/state.js'
import { apply } from '../src/host/index.js'

function makeSession(ctx: Context, id: string, meta?: { origin?: 'subagent' }) {
  const sessionId = SessionId(id)
  const log = checkSessionLog(sessionId, buildSessionHeader(sessionId, meta), undefined, undefined, 'snapshot')
  return Session.fromData(new ArraySessionData(log, ctx.sessionData), { mode: 'create' })
}

async function fixture(overrides: Partial<Settings> = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  let state = emptyState()
  ctx.provide('storageDomain', { open: async () => ({
    global: { get: () => state, set: async next => { state = structuredClone(next) } }, close: async () => {},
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
  let gatePromise: Promise<void> | undefined
  let gateActive = false
  class Adapter extends LlmAdapter {
    calls: GenerateOptions[] = []
    reply = '继续完成测试并更新文档。'
    fail = false
    override resolveModel(provider: string, model: string) {
      return Promise.resolve({
        provider, id: model, name: model,
        reasoning: { efforts: [{ id: 'low' as never, name: 'Low' }, { id: 'high' as never, name: 'High' }], defaultEffort: 'high' as never },
      })
    }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      this.calls.push(options)
      if (this.fail) throw new Error('model failed')
      if (gateActive) await gatePromise
      yield { type: 'text-delta', index: 0, text: this.reply }
      yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 5 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  const adapter = new Adapter()
  ctx.llm.registerAdapter(['test'], adapter)
  let current = { ...defaults, ...overrides }
  const fiber = await ctx.plugin({ name: 'ysk-suggest-test', inject: ['llm', 'agents', 'storageDomain'],
    apply: child => apply(child, { get: () => current } as never),
  })
  const api = async (input: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) => {
    const route = routes.get('/api/dsh-fyi/suggest')
    if (!route) throw new Error('suggest route missing')
    return route(new Request('http://host/api/dsh-fyi/suggest', {
      method: 'POST', headers, body: typeof input === 'string' ? input : JSON.stringify(input),
    }))
  }
  const session = agents[0]!.session
  const body = () => ({ sessionId: 'main', locale: 'zh-CN' })
  const sendUser = (text = '请实现输入建议功能') => {
    const event = session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    ctx.emit('session/event', session, event)
    return event
  }
  const sendHeader = () => {
    const event = session.append('request/header', { header: { config: { provider: 'test', model: 'test' } }, reason: 'initial' })
    ctx.emit('session/event', session, event)
    return event
  }
  const sendAssistant = (text = '功能已实现，并通过了类型检查。') => {
    const message = createAssistantMessage({ content: [{ type: 'text', text }], source: { provider: 'test', model: 'test' } })
    const event = session.append('assistant/message', { turn: 1, step: 1, message, stream: [] }, { surfaceOp: 'append' })
    ctx.emit('session/event', session, event)
    return message
  }
  const complete = (answer?: string) => { sendUser(); sendHeader(); return sendAssistant(answer) }
  const hold = () => {
    gateActive = true
    gatePromise = new Promise<void>(resolve => { release = resolve })
    return () => { gateActive = false; release() }
  }
  return {
    ctx, fiber, agents, adapter, api, body, session, complete, sendUser, sendHeader, sendAssistant, hold,
    settings: (patch: Partial<Settings>) => { current = { ...current, ...patch } },
  }
}

describe('输入建议宿主接口', () => {
  it('最后一条为助手回答时生成建议，并带上会话上下文与长度上限', async () => {
    const f = await fixture()
    f.complete()
    const response = await f.api(f.body())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ suggestion: '继续完成测试并更新文档。' })
    expect(f.adapter.calls).toHaveLength(1)
    const options = f.adapter.calls[0]!
    expect(options.provider).toBe('test')
    expect(options.model).toBe('test')
    expect(options.maxTokens).toBeLessThanOrEqual(512)
    expect(options.reasoningEffort).toBe('low')
    const prompt = options.messages.at(-1)!.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    expect(prompt).toContain('输入框的一次旁路预测')
    expect(options.messages.some(message => message.role === 'assistant')).toBe(true)
  })

  it('按设置语言选择提示词，auto 时使用客户端 locale', async () => {
    const f = await fixture()
    f.complete()
    await f.api({ sessionId: 'main', locale: 'en-US' })
    let prompt = f.adapter.calls[0]!.messages.at(-1)!.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    expect(prompt).toContain('side prediction for the composer')
    f.sendUser('next task')
    f.sendHeader()
    f.sendAssistant('second answer')
    f.settings({ language: 'zh-CN' })
    await f.api({ sessionId: 'main', locale: 'en-US' })
    prompt = f.adapter.calls[1]!.messages.at(-1)!.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    expect(prompt).toContain('输入框的一次旁路预测')
  })

  it('独立观察模型沿用自定义路由规则，不强制最低推理档', async () => {
    const f = await fixture({ modelMode: 'custom', provider: 'test', model: 'test' })
    f.complete()
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: '继续完成测试并更新文档。' })
    expect(f.adapter.calls[0]!.provider).toBe('test')
    expect(f.adapter.calls[0]!.reasoningEffort).toBe('high')
  })

  it('同一助手回答复用缓存，新回答重新调用；模型输出会清洗', async () => {
    const f = await fixture()
    f.adapter.reply = 'Suggestion: "补充边界测试。"'
    f.complete()
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: '补充边界测试。' })
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: '补充边界测试。' })
    expect(f.adapter.calls).toHaveLength(1)
    f.sendUser('再做一步')
    f.sendHeader()
    f.sendAssistant('第二步完成。')
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: '补充边界测试。' })
    expect(f.adapter.calls).toHaveLength(2)
  })

  it('模型返回 NONE 时输出 null 并缓存，不重复请求', async () => {
    const f = await fixture()
    f.adapter.reply = 'NONE'
    f.complete()
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: null })
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: null })
    expect(f.adapter.calls).toHaveLength(1)
  })

  it('同一回答的并发请求只调用一次模型', async () => {
    const f = await fixture()
    f.complete()
    const release = f.hold()
    const first = f.api(f.body()).then(response => response.json())
    const second = f.api(f.body()).then(response => response.json())
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(f.adapter.calls).toHaveLength(1)
    release()
    expect(await first).toEqual({ suggestion: '继续完成测试并更新文档。' })
    expect(await second).toEqual({ suggestion: '继续完成测试并更新文档。' })
    expect(f.adapter.calls).toHaveLength(1)
  })

  it('最后一条不是助手回答、或没有可用消息时不调用模型', async () => {
    const f = await fixture()
    f.sendUser()
    f.sendHeader()
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: null })
    expect(f.adapter.calls).toHaveLength(0)
    const empty = await fixture()
    expect(await (await empty.api(empty.body())).json()).toEqual({ suggestion: null })
    expect(empty.adapter.calls).toHaveLength(0)
  })

  it('关闭输入建议或主开关时不调用模型；重新开启后可生成', async () => {
    const f = await fixture({ inputSuggestions: false })
    f.complete()
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: null })
    expect(f.adapter.calls).toHaveLength(0)
    f.settings({ inputSuggestions: true, enabled: false })
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: null })
    expect(f.adapter.calls).toHaveLength(0)
    f.settings({ enabled: true })
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: '继续完成测试并更新文档。' })
    expect(f.adapter.calls).toHaveLength(1)
  })

  it('生成期间关闭开关时丢弃结果且不缓存', async () => {
    const f = await fixture()
    f.complete()
    const release = f.hold()
    const pending = f.api(f.body()).then(response => response.json())
    await new Promise(resolve => setTimeout(resolve, 10))
    f.settings({ inputSuggestions: false })
    release()
    expect(await pending).toEqual({ suggestion: null })
    f.settings({ inputSuggestions: true })
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: '继续完成测试并更新文档。' })
    expect(f.adapter.calls).toHaveLength(2)
  })

  it('模型失败时返回 null 且不缓存，下一次可重试', async () => {
    const f = await fixture()
    f.complete()
    f.adapter.fail = true
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: null })
    expect(f.adapter.calls).toHaveLength(1)
    f.adapter.fail = false
    expect(await (await f.api(f.body())).json()).toEqual({ suggestion: '继续完成测试并更新文档。' })
    expect(f.adapter.calls).toHaveLength(2)
  })

  it('拒绝子会话、非法字段、错误类型和过大请求', async () => {
    const f = await fixture()
    f.complete()
    expect((await f.api({ sessionId: 'child', locale: 'zh-CN' })).status).toBe(404)
    expect((await f.api({ sessionId: 'missing' })).status).toBe(404)
    expect((await f.api({ sessionId: 'main', extra: true })).status).toBe(400)
    expect((await f.api({ sessionId: 'main', locale: '' })).status).toBe(400)
    expect((await f.api({ sessionId: 'main', locale: 'x'.repeat(65) })).status).toBe(400)
    expect((await f.api('{')).status).toBe(400)
    expect((await f.api(f.body(), {})).status).toBe(415)
    expect((await f.api(JSON.stringify({ sessionId: 'main', padding: 'x'.repeat(8192) }))).status).toBe(413)
    expect(f.adapter.calls).toHaveLength(0)
  })
})

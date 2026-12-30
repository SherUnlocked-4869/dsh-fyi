import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-client-connection'
import { defineDomain } from '@deepseek-ai/dsh-storage-domain'
import { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { emptyState, stateSchema } from '../core/state.js'
import { controlSchema } from '../core/observation.js'
import { languageOf } from '../core/config.js'
import { workspace } from './topics.js'
import type { Frame } from './references.js'
import { Engine } from './engine.js'
import { generate } from './generate.js'
import { isMainRequest } from './request.js'
import { Suggester } from './suggestion.js'
import type { Config as LiveConfig } from './config.js'
export { Config } from './config.js'

export const name = 'dsh-fyi'
export const inject = ['llm', 'agents', 'storageDomain']
const spec = defineDomain({
  name: 'you_should_know', version: 1, tables: {},
  global: { schema: stateSchema, initial: emptyState() },
})
const requestSchema = z.object({
  sessionId: z.string().min(1).max(256),
  clientId: z.string().min(1).max(128).optional(),
  visible: z.boolean().optional(),
  locale: z.string().min(1).max(64).optional(),
  viewId: z.string().max(128).optional(),
  action: z.enum(['expand', 'known', 'dismiss', 'helpful', 'irrelevant', 'unclear', 'chat', 'chat-confirm',
    'later', 'restore', 'remove', 'share', 'simple', 'example', 'deeper', 'source']).optional(),
  control: controlSchema.optional(),
  turn: z.number().int().nonnegative().optional(),
}).strict().refine(value => !value.control || !value.action)
const scopeId = z.string().regex(/^(?:[0-9a-f]{24}|shared|global)$/u)
const topicsRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('scopes') }).strict(),
  z.object({ action: z.literal('read'), scope: scopeId.optional() }).strict(),
  z.object({ action: z.literal('forget'), scope: scopeId, line: z.string().min(1).max(240) }).strict(),
  z.object({ action: z.literal('clear'), list: z.enum(['seen', 'known']), scope: scopeId.optional() }).strict(),
])
const suggestionRequestSchema = z.object({
  sessionId: z.string().min(1).max(256),
  locale: z.string().min(1).max(64).optional(),
}).strict()
const historyRequestSchema = z.object({ sessionId: z.string().min(1).max(256) }).strict()

class RequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

async function body(request: Request): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new RequestError('请使用 JSON 请求。', 415)
  }
  const reader = request.body?.getReader()
  if (!reader) throw new RequestError('请求缺少内容。')
  let text = ''
  let size = 0
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 8192) { await reader.cancel(); throw new RequestError('请求过大。', 413) }
      text += decoder.decode(value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally { reader.releaseLock() }
}

export async function apply(ctx: Context, config: LiveConfig): Promise<void> {
  const initial = config.get()
  if (initial.modelMode === 'custom' && (!initial.provider || !initial.model)) throw new Error('独立观察模型必须同时配置提供方和模型。')
  const domain = await ctx.storageDomain.open(spec)
  const frames = new Map<string, Frame>()
  const sources = new Map<string, Map<string, Frame>>()
  const sessionOf = (id: string) => ctx.agents.get(SessionId(id))?.session
  // 重载时从宿主的轮次投影定位最后一步，只取这一个事件，不回放整段会话。
  const latestFrame = async (id: string) => {
    const session = sessionOf(id)
    if (!session || !session.seq || frames.has(id)) return frames.get(id)
    const seq = ctx.agents.turnBoundaryOf(session).lastStepStartSeq
    if (seq == null) return
    const [event] = await session.readEvents(SessionLogOffset(seq), SessionLogOffset(seq + 1))
    if (session !== sessionOf(id)) return
    if (event?.type === 'step/start' && !frames.has(id)) frames.set(id, event.data)
    return frames.get(id)
  }
  const engine = new Engine(domain.global.get(), {
    settings: () => config.get(), save: state => domain.global.set(state), now: Date.now,
    generate: (snapshot, prompt, settings, signal, meter) => ctx.agents.withoutInitiator(() => generate(ctx, snapshot, prompt, settings, signal, meter)),
    workspace: id => workspace(id, sessionOf(id)?.header.cwd),
    messages: id => sessionOf(id)?.deriveMessages() ?? [],
    frame: (id, message) => sources.get(id)?.get(message),
    current: async id => {
      const session = sessionOf(id)
      if (!session || session.header.origin === 'subagent') return
      const frame = frames.get(id) ?? await latestFrame(id)
      if (!frame || sessionOf(id) !== session) return
      const header = session.requestHeader()
      if (!header) return
      const messages = session.deriveMessages()
      if (!messages.length) return
      return { turn: frame.turn, step: frame.step, options: { ...header.config, sessionId: session.id,
        messages, tools: header.tools, toolHistory: session.toolHistory() } }
    },
    error: () => console.warn('[FYI] 观察或状态保存失败，请检查模型与存储配置。'),
  })
  const suggestions = new Suggester({
    settings: () => config.get(),
    source: (id, locale) => {
      const session = sessionOf(id)
      if (!session || session.header.origin === 'subagent') return
      const messages = session.deriveMessages()
      const last = messages.at(-1)
      if (!last || last.role !== 'assistant') return
      const text = last.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim()
      if (!text) return
      const header = session.requestHeader()
      if (!header) return
      let toolHistory
      try { toolHistory = session.toolHistory() } catch { /* 工具历史尚未注册时仍可生成建议 */ }
      return {
        key: last.id,
        language: languageOf(config.get().language, locale ?? 'en-US'),
        options: { ...header.config, sessionId: session.id, messages, tools: header.tools, toolHistory,
          maxTokens: Math.min(header.config.maxTokens ?? 512, 512) },
      }
    },
    generate: async (snapshot, prompt, settings, signal) => {
      const options = { ...snapshot }
      // 预测是短文本任务：跟随主会话时选该模型支持的最低推理档，避免高推理档拖慢或耗尽短输出预算。
      if (settings.modelMode !== 'custom') {
        try {
          const info = await ctx.llm.resolveModelInfo(options.provider, options.model, signal)
          const lowest = info.reasoning?.efforts[0]?.id
          if (lowest !== undefined) options.reasoningEffort = lowest
          else delete options.reasoningEffort
        } catch (error) {
          if (signal.aborted) throw error
        }
      }
      return ctx.agents.withoutInitiator(() => generate(ctx, options, prompt, settings, signal))
    },
    error: error => console.warn('[FYI] 输入建议生成失败，请检查模型配置。', error),
  })
  ctx.effect(() => async () => { suggestions.dispose(); await engine.dispose(); await domain.close() })
  ctx.on('session/event', (session, event) => {
    const id = session.id
    if (session.header.origin === 'subagent') return
    if (event.type === 'assistant/message' || event.type === 'tool/result' || event.type === 'user/message') {
      const frame = event.type === 'user/message' ? frames.get(id) : event.data
      const message = event.type === 'user/message' ? event.data : event.data.message
      if (frame) {
        const recent = sources.get(id) ?? new Map<string, Frame>()
        recent.set(message.id, { turn: frame.turn, step: frame.step })
        if (recent.size > 512) recent.delete(recent.keys().next().value!)
        sources.set(id, recent)
      }
    }
    // LOOP 在步骤开始后提交用户消息，按消息事件计数，避免把上轮输入算到新提醒上。
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      engine.beginTurn(id, frames.get(id)?.turn ?? 0, 1, false)
    }
    if (event.type === 'step/start') {
      frames.set(id, event.data)
      engine.track(id, event.data)
      if (event.data.step === 1) {
        engine.beginTurn(id, event.data.turn, 0)
      }
    }
  })
  ctx.on('llm/stream', (options, next) => {
    const id = options.sessionId
    const frame = id ? frames.get(id) : undefined
    const session = id ? ctx.agents.get(SessionId(id))?.session : undefined
    if (id && frame && session && session.header.origin !== 'subagent'
      && isMainRequest(options, session, ctx.agents.currentInitiator()?.id)) {
      engine.capture(id, frame.turn, frame.step, options)
    }
    return next()
  })
  ctx.on('session/disposed', session => {
    frames.delete(session.id)
    sources.delete(session.id)
    engine.endSession(session.id)
    suggestions.forget(session.id)
  })
  ctx.inject(['connection'], child => {
    child.connection.fetch.register({
      path: '/api/dsh-fyi/history', methods: ['POST'], requestBody: 'streaming',
      fetch: async request => {
        try {
          const input = historyRequestSchema.parse(await body(request))
          const session = sessionOf(input.sessionId)
          if (!session || session.header.origin === 'subagent') return Response.json({ error: '会话不存在。' }, { status: 404 })
          return Response.json({ history: await engine.history(input.sessionId) }, { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
          if (error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status })
          if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ error: '请求字段无效。' }, { status: 400 })
          return Response.json({ error: '无法读取提示记录。' }, { status: 500 })
        }
      },
    })
    child.connection.fetch.register({
      path: '/api/dsh-fyi/topics', methods: ['POST'], requestBody: 'streaming',
      fetch: async request => {
        try {
          const input = topicsRequestSchema.parse(await body(request))
          const topics = input.action === 'scopes' ? await engine.scopes()
            : input.action === 'clear' ? await engine.clearTopics(input.list, input.scope)
            : input.action === 'forget' ? await engine.forget(input.scope, input.line) : await engine.topics(input.scope)
          return Response.json(topics, { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
          if (error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status })
          if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ error: '请求字段无效。' }, { status: 400 })
          return Response.json({ error: '无法处理主题记录请求。' }, { status: 500 })
        }
      },
    })
    child.connection.fetch.register({
      path: '/api/dsh-fyi', methods: ['POST'], requestBody: 'streaming',
      fetch: async request => {
        try {
          const input = requestSchema.parse(await body(request))
          const session = sessionOf(input.sessionId)
          if (!session || session.header.origin === 'subagent') return Response.json({ error: '会话不存在。' }, { status: 404 })
          if (input.clientId && input.visible !== undefined) {
            engine.presenceUpdate(input.sessionId, input.clientId, input.visible, input.locale)
            if (input.visible && config.get().enabled && !frames.has(input.sessionId)) {
              const frame = await latestFrame(input.sessionId)
              if (frame) engine.track(input.sessionId, frame)
            }
          }
          let accepted: boolean | undefined
          if (input.control) accepted = await engine.control(input.sessionId, input.control, input.turn)
          if (input.action) {
            if (!input.viewId) return Response.json({ error: '请求缺少提醒标识。' }, { status: 400 })
            if (input.action === 'source') {
              const quote = await engine.evidence(input.sessionId, input.viewId)
              return Response.json({ quote }, { headers: { 'cache-control': 'no-store' } })
            }
            accepted = await engine.action(input.sessionId, input.viewId, input.action)
          }
          return Response.json({ ...await engine.read(input.sessionId), accepted }, { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
          if (error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status })
          if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ error: '请求字段无效。' }, { status: 400 })
          return Response.json({ error: '无法处理提醒请求。' }, { status: 500 })
        }
      },
    })
    child.connection.fetch.register({
      path: '/api/dsh-fyi/suggest', methods: ['POST'], requestBody: 'streaming',
      fetch: async request => {
        try {
          const input = suggestionRequestSchema.parse(await body(request))
          const session = sessionOf(input.sessionId)
          if (!session || session.header.origin === 'subagent') return Response.json({ error: '会话不存在。' }, { status: 404 })
          const suggestion = await suggestions.suggest(input.sessionId, input.locale)
          return Response.json({ suggestion }, { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
          if (error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status })
          if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ error: '请求字段无效。' }, { status: 400 })
          return Response.json({ error: '无法生成输入建议。' }, { status: 500 })
        }
      },
    })
  })
}

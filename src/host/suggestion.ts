import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { Language, Settings } from '../core/config.js'
import { suggestionPrompt, trimSuggestion } from '../core/suggestion.js'

export interface SuggestionSource {
  /** 该回答的稳定标识（最后一条助手消息 id）。 */
  readonly key: string
  readonly options: GenerateOptions
  readonly language: Language
}

export interface SuggestionPorts {
  settings(): Settings
  /** 读取当前会话已完成回答的上下文；没有可预测回答时返回 undefined。 */
  source(sessionId: string, locale?: string): SuggestionSource | undefined
  generate(options: GenerateOptions, prompt: string, settings: Settings, signal: AbortSignal): Promise<string>
  error(error: unknown): void
}

interface CacheEntry { suggestion: string | null }
interface Inflight { key: string; controller: AbortController; promise: Promise<string | null> }

const MAX_CACHE = 64
export const SUGGESTION_TIMEOUT_MS = 15_000

function abortable(signal: AbortSignal, run: () => Promise<string>): Promise<string> {
  let abort: (() => void) | undefined
  return new Promise<string>((resolve, reject) => {
    abort = () => reject(signal.reason ?? new Error('aborted'))
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    else void run().then(resolve, reject)
  }).finally(() => { if (abort) signal.removeEventListener('abort', abort) })
}

/**
 * 输入建议的宿主状态：每个会话只保留最近一条建议，同一回答的并发请求共享
 * 一次模型调用。缓存只在内存中，不写入会话或存储域。
 */
export class Suggester {
  private readonly cache = new Map<string, CacheEntry>()
  private readonly inflight = new Map<string, Inflight>()
  private closed = false

  constructor(private readonly ports: SuggestionPorts, private readonly timeoutMs = SUGGESTION_TIMEOUT_MS) {}

  private remember(key: string, suggestion: string | null): void {
    this.cache.delete(key)
    this.cache.set(key, { suggestion })
    while (this.cache.size > MAX_CACHE) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined) break
      this.cache.delete(oldest)
    }
  }

  private recall(key: string): CacheEntry | undefined {
    const entry = this.cache.get(key)
    if (entry) {
      this.cache.delete(key)
      this.cache.set(key, entry)
    }
    return entry
  }

  async suggest(sessionId: string, locale?: string): Promise<string | null> {
    if (this.closed) return null
    const settings = this.ports.settings()
    if (!settings.enabled || !settings.inputSuggestions) return null
    const source = this.ports.source(sessionId, locale)
    if (!source) return null
    const cacheKey = `${sessionId}\u0000${source.key}`
    const cached = this.recall(cacheKey)
    if (cached) return cached.suggestion

    const running = this.inflight.get(sessionId)
    if (running?.key === source.key) return running.promise
    if (running) running.controller.abort()

    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.timeoutMs)])
    const prompt = suggestionPrompt(source.language)
    const task = (async (): Promise<string | null> => {
      try {
        const raw = await abortable(signal, () => this.ports.generate(source.options, prompt, settings, signal))
        const suggestion = trimSuggestion(raw)
        const currentSettings = this.ports.settings()
        if (!currentSettings.enabled || !currentSettings.inputSuggestions) return null
        if (!this.closed && !signal.aborted) this.remember(cacheKey, suggestion)
        return suggestion
      } catch (error) {
        if (!this.closed && !signal.aborted) this.ports.error(error)
        return null
      } finally {
        const current = this.inflight.get(sessionId)
        if (current?.controller === controller) this.inflight.delete(sessionId)
      }
    })()
    this.inflight.set(sessionId, { key: source.key, controller, promise: task })
    return task
  }

  /** 会话销毁或切换后丢弃该会话的缓存并中止在途预测。 */
  forget(sessionId: string): void {
    const prefix = sessionId + '\u0000'
    for (const key of [...this.cache.keys()]) if (key.startsWith(prefix)) this.cache.delete(key)
    const running = this.inflight.get(sessionId)
    if (running) {
      running.controller.abort()
      this.inflight.delete(sessionId)
    }
  }

  dispose(): void {
    this.closed = true
    for (const running of this.inflight.values()) running.controller.abort()
    this.inflight.clear()
    this.cache.clear()
  }
}

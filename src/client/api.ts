import { z } from 'zod'
import { historyEntrySchema, scopeSchema, topicsSchema, viewSchema, type HistoryEntry, type TopicList, type Topics } from '../core/state.js'
import { statusSchema } from '../core/observation.js'
export const responseSchema = z.object({
  enabled: z.boolean(), pollIntervalMs: z.number().min(500).max(10_000),
  view: viewSchema.optional(), accepted: z.boolean().optional(), canExplain: z.boolean().optional(),
  status: statusSchema.optional(), later: z.array(viewSchema.pick({ id: true, line: true })).optional(),
  historyCount: z.number().int().nonnegative().optional(),
})
export type ResponseState = z.infer<typeof responseSchema>
export type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>
export const suggestionResponseSchema = z.object({ suggestion: z.string().nullable() })
export function createSuggestionApi(fetcher: Fetch) {
  return async (sessionId: string, locale: string, signal: AbortSignal): Promise<string | undefined> => {
    const response = await fetcher('/api/dsh-fyi/suggest', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, locale }), signal, credentials: 'same-origin',
    })
    if (!response.ok) throw new Error('无法生成输入建议。')
    return suggestionResponseSchema.parse(await response.json()).suggestion ?? undefined
  }
}
export type SuggestionApi = ReturnType<typeof createSuggestionApi>
export function createApi(fetcher: Fetch) {
  return async (body: Record<string, unknown>, signal: AbortSignal): Promise<ResponseState> => {
    const response = await fetcher('/api/dsh-fyi', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal, credentials: 'same-origin',
    })
    if (!response.ok) throw new Error('提醒接口不可用。')
    return responseSchema.parse(await response.json())
  }
}
export type Api = ReturnType<typeof createApi>
export function createHistoryApi(fetcher: Fetch) {
  return async (sessionId: string, signal: AbortSignal): Promise<HistoryEntry[]> => {
    const response = await fetcher('/api/dsh-fyi/history', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }), signal, credentials: 'same-origin',
    })
    if (!response.ok) throw new Error('提示记录接口不可用。')
    return z.object({ history: z.array(historyEntrySchema) }).parse(await response.json()).history
  }
}
export type HistoryApi = ReturnType<typeof createHistoryApi>
export function createSourceApi(fetcher: Fetch) {
  return async (sessionId: string, viewId: string, signal: AbortSignal) => {
    const response = await fetcher('/api/dsh-fyi', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, viewId, action: 'source' }), signal, credentials: 'same-origin' })
    if (!response.ok) throw new Error('无法读取依据。')
    return z.object({ quote: z.string().optional() }).parse(await response.json()).quote
  }
}
export type TopicRequest = { action: 'read'; scope?: string } | { action: 'clear'; list: TopicList; scope?: string }
  | { action: 'forget'; scope: string; line: string }
export function createTopicsApi(fetcher: Fetch) {
  const request = async (body: TopicRequest | { action: 'scopes' }, signal: AbortSignal): Promise<unknown> => {
    const response = await fetcher('/api/dsh-fyi/topics', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal, credentials: 'same-origin',
    })
    if (!response.ok) throw new Error('主题记录接口不可用。')
    return response.json()
  }
  return Object.assign(async (body: TopicRequest, signal: AbortSignal): Promise<Topics> => topicsSchema.parse(await request(body, signal)), {
    scopes: async (signal: AbortSignal) => z.array(scopeSchema).parse(await request({ action: 'scopes' }, signal)),
  })
}

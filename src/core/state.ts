import { z } from 'zod'
import { usageSchema } from './observation.js'

export const referenceSchema = z.object({
  role: z.enum(['user', 'assistant', 'tool']), message: z.string(),
  block: z.number().int().nonnegative(), offset: z.number().int().nonnegative(),
  length: z.number().int().min(4).max(160), digest: z.string(),
  turn: z.number().optional(), step: z.number().optional(), tool: z.string().optional(),
})
export type Reference = z.infer<typeof referenceSchema>
export const styleSchema = z.enum(['simple', 'example', 'deeper'])
export type ExplanationStyle = z.infer<typeof styleSchema>
export const viewSchema = z.object({
  id: z.string(),
  kind: z.enum(['offer', 'explaining', 'explained', 'asked', 'failed']),
  line: z.string(),
  tag: z.enum(['You should know', 'Heads up']),
  explanation: z.string().optional(),
  shownAt: z.number(),
  promptsSurvived: z.number().int().nonnegative(),
  expanded: z.boolean().default(false),
  language: z.enum(['zh-CN', 'en-US']).optional(),
  turn: z.number().optional(),
  step: z.number().optional(),
  expiresAt: z.number().optional(),
  reference: referenceSchema.optional(),
  style: styleSchema.optional(),
  styleFailed: z.boolean().optional(),
  rephrasing: z.boolean().optional(),
  scope: z.string().optional(),
  reopened: z.boolean().optional(),
})
export type View = z.infer<typeof viewSchema>
export const historyLimit = 200
export const historyEntrySchema = z.object({
  id: z.string(), line: z.string(), tag: z.enum(['You should know', 'Heads up']),
  explanation: z.string().optional(), shownAt: z.number(),
  turn: z.number().optional(), step: z.number().optional(),
  language: z.enum(['zh-CN', 'en-US']).optional(),
  reference: referenceSchema.optional(), scope: z.string().optional(),
})
export type HistoryEntry = z.infer<typeof historyEntrySchema>
export const sessionSchema = z.object({
  id: z.string(),
  offeredTurn: z.number().optional(),
  askedTurn: z.number().optional(),
  observationTurn: z.number().optional(),
  observationChecks: z.number().int().nonnegative().optional(),
  view: viewSchema.optional(),
  later: z.array(viewSchema).max(10).optional(),
  history: z.array(historyEntrySchema).max(historyLimit).optional(),
  ignored: z.number().optional(),
  skip: z.number().optional(),
})
export type SessionState = z.infer<typeof sessionSchema>
export const topicsSchema = z.object({
  seen: z.array(z.string()).max(50),
  known: z.array(z.string()).max(50),
})
export type Topics = z.infer<typeof topicsSchema>
export type TopicList = keyof Topics
export const scopeSchema = z.object({ id: z.string(), label: z.string() })
export type Scope = z.infer<typeof scopeSchema>
export const observationSchema = z.object({
  id: z.string(), turn: z.number(), checks: z.number().int().nonnegative(),
  manual: z.number().optional(), reminders: z.number().int().nonnegative().optional(), offered: z.boolean().optional(),
  lastStep: z.number().optional(), emptyStreak: z.number().optional(),
  usage: usageSchema.optional(),
})
export type Observation = z.infer<typeof observationSchema>
export const stateSchema = topicsSchema.extend({
  sessions: z.array(sessionSchema).max(32),
  observations: z.array(observationSchema).optional(),
  controls: z.array(z.object({ id: z.string(), pausedTurn: z.number().optional(), muted: z.boolean().optional() })).optional(),
  scopes: z.array(scopeSchema.extend(topicsSchema.shape)).max(64).optional(),
  shared: z.array(z.string()).max(50).optional(),
  ignored: z.number().int().nonnegative(),
  skip: z.number().int().nonnegative(),
})
export type State = z.infer<typeof stateSchema>
export const emptyState = (): State => ({ seen: [], known: [], sessions: [], observations: [], ignored: 0, skip: 0 })

// 旧版可能只在会话或观察记录中标记已展示。两个标记代表同一条提醒。
export function restoreObservations(state: State): Observation[] {
  const sessions = new Map(state.sessions.map(session => [session.id, session]))
  const observations = (state.observations ?? []).map(row => {
    const session = sessions.get(row.id)
    sessions.delete(row.id)
    return { ...row, reminders: row.reminders ?? Number(row.offered || session?.offeredTurn === row.turn) }
  })
  for (const session of sessions.values()) {
    const turn = session.observationTurn ?? session.offeredTurn
    if (turn !== undefined) observations.push({ id: session.id, turn, checks: session.observationChecks ?? 0,
      reminders: Number(session.offeredTurn === turn) })
  }
  return observations
}

export function backoff(ignored: number): number {
  return ignored < 3 ? 0 : 2 ** Math.min(ignored - 3, 4)
}

export function topicKey(value: string): string {
  return value.trim().toLowerCase().replace(/[.。．!?！？…]+$/u, '').trimEnd()
}

export function addTopic(topics: string[], topic: string, punctuation = false): string[] {
  const normalize = punctuation ? topicKey : (value: string) => value.toLowerCase()
  if (topics.some(value => normalize(value) === normalize(topic))) return topics
  return [...topics, topic].slice(-50)
}

// 中断重述时仍可回看上一版。首次生成中断则没有可供展示的旧解释。
export function interrupted(view: View): View {
  if (view.kind !== 'explaining') return view
  return view.rephrasing && view.explanation
    ? { ...view, kind: 'explained', rephrasing: undefined, styleFailed: true }
    : { ...view, kind: 'failed', rephrasing: undefined }
}

export function archive(session: SessionState, view: View): SessionState {
  const entry = interrupted(view)
  return { ...session, view: undefined, later: [entry, ...(session.later ?? []).filter(v => v.id !== view.id)].slice(0, 10) }
}

function entryOf(view: View, previous?: HistoryEntry): HistoryEntry {
  const explanation = view.explanation ?? previous?.explanation
  return {
    id: view.id, line: view.line, tag: view.tag, shownAt: view.shownAt,
    ...(explanation !== undefined ? { explanation } : {}),
    ...(view.turn !== undefined ? { turn: view.turn } : {}),
    ...(view.step !== undefined ? { step: view.step } : {}),
    ...(view.language !== undefined ? { language: view.language } : {}),
    ...(view.reference ? { reference: view.reference } : {}),
    ...(view.scope !== undefined ? { scope: view.scope } : {}),
  }
}

// 暂时的反馈卡不是新提醒；只记录和更新有内容的提醒，保留先前的解释。
export function remember(session: SessionState, view: View): SessionState {
  if (view.kind === 'asked') return session
  const previous = session.history?.find(item => item.id === view.id)
  const entry = entryOf(view, previous)
  const history = [entry, ...(session.history ?? []).filter(item => item.id !== view.id)]
    .sort((a, b) => b.shownAt - a.shownAt).slice(0, historyLimit)
  return { ...session, history }
}

// 升级时把仍保留在当前提醒或稍后看的旧记录补入历史。
export function restoreHistory(session: SessionState): SessionState {
  if (session.history !== undefined) return session
  const views = [...(session.view ? [session.view] : []), ...(session.later ?? [])]
    .filter(view => view.kind !== 'asked')
  if (!views.length) return session
  return views.reduce(remember, { ...session } as SessionState)
}

export function replaceSession(state: State, session: SessionState, now: number): State {
  const rest = state.sessions.filter(item => item.id !== session.id)
  const protectedView = (item: SessionState) => !!item.later?.length || item.view !== undefined
    && ['offer', 'explaining', 'explained'].includes(item.view.kind)
    && now - item.view.shownAt < 259_200_000
  const victims = [...rest].reverse().filter(item => !protectedView(item))
    .concat([...rest].reverse().filter(protectedView))
    .slice(0, Math.max(0, rest.length + 1 - 32))
  return { ...state, sessions: [session, ...rest.filter(item => !victims.includes(item))] }
}

import { z } from 'zod'
import type { Settings } from './config.js'
import type { Observation } from './state.js'

export const controlSchema = z.enum(['manual', 'pause', 'mute', 'resume'])
export type Control = z.infer<typeof controlSchema>
export const outcomeSchema = z.enum(['none', 'duplicate', 'offered', 'invalid', 'error', 'cancelled'])
export type Outcome = z.infer<typeof outcomeSchema>
export const usageSchema = z.object({
  generations: z.number(), explanations: z.number(), reported: z.number(), input: z.number(), output: z.number(),
  lastAt: z.number().optional(), result: outcomeSchema.optional(),
})
export type Usage = z.infer<typeof usageSchema>
export function emptyUsage(): Usage {
  return { generations: 0, explanations: 0, reported: 0, input: 0, output: 0 }
}
export const statusSchema = z.object({
  turn: z.number().optional(), step: z.number().optional(), next: z.number().optional(),
  reason: z.enum(['waiting', 'checking', 'explaining', 'active', 'offered', 'limit', 'paused', 'muted', 'backoff', 'manual', 'ready']),
  checks: z.number(), manual: z.number(), usage: usageSchema, skip: z.number(), scope: z.string(),
  reminders: z.number().int().nonnegative().optional(),
  maxRemindersPerTurn: z.number().int().nonnegative().optional(),
  maxChecksPerTurn: z.number().int().nonnegative().optional(),
  paused: z.boolean(), muted: z.boolean(), canManual: z.boolean(), canRewrite: z.boolean(),
})
export type Status = z.infer<typeof statusSchema>

export function reachedLimit(settings: Settings, observation?: Observation): 'offered' | 'limit' | undefined {
  if (settings.maxRemindersPerTurn > 0 && (observation?.reminders ?? 0) >= settings.maxRemindersPerTurn) return 'offered'
  if (settings.maxChecksPerTurn > 0 && (observation?.checks ?? 0) >= settings.maxChecksPerTurn) return 'limit'
}

// 固定模式对齐主会话的模型步骤。智能模式只在确认无提醒后拉开间隔，最多八倍。
export function dueStep(settings: Settings, observation?: Observation): number {
  if (!observation?.lastStep || settings.schedule !== 'adaptive') return settings.checkEvery + 1
  return observation.lastStep + settings.checkEvery * 2 ** Math.min(3, observation.emptyStreak ?? 0)
}
export function nextStep(settings: Settings, step: number, observation?: Observation): number | undefined {
  if (settings.schedule === 'manual') return
  if (settings.schedule === 'adaptive') return Math.max(step + 1, dueStep(settings, observation))
  return 1 + Math.ceil(step / settings.checkEvery) * settings.checkEvery
}

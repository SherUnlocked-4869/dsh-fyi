export interface SuggestionConditions {
  enabled: boolean
  running: boolean
  subagent: boolean
  removed: boolean
  draft: string
  attachments: number
  phase: string
  queued: number
  composing: boolean
}

/** 是否处于可展示/接受输入建议的空闲输入状态。 */
export function canOfferSuggestion(conditions: SuggestionConditions): boolean {
  return conditions.enabled
    && !conditions.running
    && !conditions.subagent
    && !conditions.removed
    && conditions.draft === ''
    && conditions.attachments === 0
    && conditions.phase === 'plain'
    && conditions.queued === 0
    && !conditions.composing
}

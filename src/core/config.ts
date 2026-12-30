export type Language = 'zh-CN' | 'en-US'
export interface Settings {
  enabled: boolean
  language: 'auto' | Language
  modelMode: 'follow' | 'custom'
  provider: string
  model: string
  checkEvery: number
  maxChecksPerTurn: number
  maxRemindersPerTurn: number
  schedule: 'fixed' | 'adaptive' | 'manual'
  topicScope: 'workspace' | 'global'
  pollIntervalMs: number
  presenceLeaseMs: number
  inputSuggestions: boolean
}
export const defaults: Settings = {
  enabled: true, language: 'auto', modelMode: 'follow', provider: '', model: '', checkEvery: 6,
  maxChecksPerTurn: 0, maxRemindersPerTurn: 1, schedule: 'fixed', topicScope: 'workspace',
  pollIntervalMs: 2000, presenceLeaseMs: 20_000, inputSuggestions: true,
}

export function languageOf(setting: Settings['language'] = 'auto', locale = 'en-US'): Language {
  return setting === 'auto' ? /^zh(?:-|$)/iu.test(locale) ? 'zh-CN' : 'en-US' : setting
}

import { describe, expect, it } from 'vitest'
import { canOfferSuggestion, type SuggestionConditions } from '../src/client/suggestion-logic.js'

const idle: SuggestionConditions = {
  enabled: true, running: false, subagent: false, removed: false,
  draft: '', attachments: 0, phase: 'plain', queued: 0, composing: false,
}

describe('输入建议可用条件', () => {
  it('空输入框、主会话、回答结束且页面空闲时可用', () => {
    expect(canOfferSuggestion(idle)).toBe(true)
  })
  it.each([
    ['功能关闭', { enabled: false }],
    ['回答正在生成', { running: true }],
    ['子会话', { subagent: true }],
    ['会话已移除', { removed: true }],
    ['已有草稿', { draft: '继续' }],
    ['已有附件', { attachments: 1 }],
    ['正在提交或命令模式', { phase: 'sending' }],
    ['存在排队消息', { queued: 1 }],
    ['正在 IME 组合输入', { composing: true }],
  ] as const)('%s 时不可用', (_label, patch) => {
    expect(canOfferSuggestion({ ...idle, ...patch })).toBe(false)
  })
})

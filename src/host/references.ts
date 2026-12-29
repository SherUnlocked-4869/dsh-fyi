import { createHash } from 'node:crypto'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { Reference } from '../core/state.js'

type Messages = GenerateOptions['messages']
export interface Frame { turn: number; step: number }

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

// 不把模型返回的引用直接交给界面，也不把工具输出复制到持久状态。
function safeExcerpt(value: string): boolean {
  return value.length >= 4 && value.length <= 160
    && !/[\p{Cc}\p{Cf}]|(?:bearer|token|api[_-]?key|passw(?:or)?d|secret|cookie|authorization|密钥|密码|凭证|令牌)|[A-Za-z0-9_+/=-]{24,}|[\w.+-]+@[\w.-]+|\d{9,}|(?:[a-z]:[\\/]|\/(?:home|users)\/)/iu.test(value)
}

function safeLocation(text: string, offset: number, length: number): boolean {
  const nearby = text.slice(Math.max(0, offset - 80), offset + length + 40)
  return !/(?:bearer\s+|(?:token|api[_-]?key|passw(?:or)?d|secret|cookie|authorization|密钥|密码|凭证|令牌)\s*['"]?\s*[:=：])/iu.test(nearby)
}

export function locateSource(messages: Messages, quote?: string, frame?: (message: string) => Frame | undefined): Reference | undefined {
  if (!quote || !safeExcerpt(quote) || /^none[.!。]?$/iu.test(quote)) return
  let match: Reference | undefined
  for (const message of messages) {
    if (!message.id || message.role === 'developer' || message.role === 'system'
      || (message.role === 'user' && message.source.kind !== 'user')) continue
    for (const [block, content] of message.content.entries()) {
      if (content.type !== 'text') continue
      const offset = content.text.indexOf(quote)
      if (offset === -1) continue
      // 多条消息都吻合时不能判断实际来源。
      if (match || content.text.indexOf(quote, offset + 1) !== -1 || !safeLocation(content.text, offset, quote.length)) return
      const location = frame?.(message.id)
      match = { message: message.id, block, role: message.role, offset, length: quote.length,
        digest: digest(quote), ...(location && { turn: location.turn, step: location.step }) }
      if (message.role === 'tool') {
        for (const previous of messages) {
          if (previous.role !== 'assistant') continue
          const call = previous.content.find(item => item.type === 'tool-call' && item.id === message.toolCallId)
          if (call?.type === 'tool-call' && /^[\w.-]{1,80}$/u.test(call.name)) { match.tool = call.name; break }
        }
      }
    }
  }
  return match
}

export function excerpt(messages: Messages, reference: Reference): string | undefined {
  const message = messages.find(item => item.id === reference.message && item.role === reference.role)
  if (!message || (message.role === 'user' && message.source?.kind !== 'user')) return
  const block = message.content[reference.block]
  if (block?.type !== 'text') return
  const value = block.text.slice(reference.offset, reference.offset + reference.length)
  if (safeExcerpt(value) && safeLocation(block.text, reference.offset, reference.length) && digest(value) === reference.digest) return value
}

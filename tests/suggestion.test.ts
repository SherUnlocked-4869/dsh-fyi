import { describe, expect, it, vi } from 'vitest'
import { defaults, type Settings } from '../src/core/config.js'
import { MAX_SUGGESTION_CHARS, suggestionPrompt, trimSuggestion } from '../src/core/suggestion.js'
import { Suggester, type SuggestionPorts, type SuggestionSource } from '../src/host/suggestion.js'

function settings(over: Partial<Settings> = {}): Settings {
  return { ...defaults, ...over }
}

function source(key = 'assistant-1', language: SuggestionSource['language'] = 'zh-CN'): SuggestionSource {
  return { key, language, options: { provider: 'test', model: 'test', messages: [] } }
}

interface Gate { promise: Promise<void>; release: () => void }
function gate(): Gate {
  let release!: () => void
  return { promise: new Promise<void>(resolve => { release = resolve }), release }
}

describe('输入建议提示词与清洗', () => {
  it('中英文提示词要求只预测下一条用户消息并允许 NONE', () => {
    for (const language of ['zh-CN', 'en-US'] as const) {
      const prompt = suggestionPrompt(language)
      expect(prompt.length).toBeGreaterThan(80)
      expect(prompt).toContain('NONE')
      expect(prompt).toContain('240')
    }
    expect(suggestionPrompt('zh-CN')).toContain('下一条')
    expect(suggestionPrompt('en-US')).toContain('next message')
  })

  it('保留普通建议并清理前缀、列表和引号', () => {
    expect(trimSuggestion('继续完成测试。')).toBe('继续完成测试。')
    expect(trimSuggestion('Suggestion: "继续完成测试。"')).toBe('继续完成测试。')
    expect(trimSuggestion('建议：继续完成测试。')).toBe('继续完成测试。')
    expect(trimSuggestion('- 继续完成测试。')).toBe('继续完成测试。')
    expect(trimSuggestion('1. 建议：继续完成测试。')).toBe('继续完成测试。')
    expect(trimSuggestion('“继续完成测试。”')).toBe('继续完成测试。')
    expect(trimSuggestion('Next message: run the tests')).toBe('run the tests')
  })

  it('跳过代码围栏与空行，只取第一行建议', () => {
    expect(trimSuggestion('\n\n```\n建议：补充测试\n```\n')).toBe('补充测试')
    expect(trimSuggestion('继续完成测试。\n顺便更新文档。')).toBe('继续完成测试。')
    expect(trimSuggestion('   \n  \n')).toBeNull()
  })

  it.each(['NONE', 'NONE.', 'skip', 'Skip!', 'no suggestion', '无', '没有。', '暂无'])('弃权标记 %s 返回 null', value => {
    expect(trimSuggestion(value)).toBeNull()
  })

  it('移除控制字符和零宽字符并折叠空白', () => {
    expect(trimSuggestion('继\u0000续\u200b  完成\t测试\u0007。')).toBe('继续 完成 测试。')
  })

  it('超过最大长度时截断，含空白优先在词边界截断', () => {
    const words = trimSuggestion('word '.repeat(100))
    expect(words).not.toBeNull()
    expect(words!.length).toBeLessThanOrEqual(MAX_SUGGESTION_CHARS)
    expect(words!.endsWith('word')).toBe(true)
    const cjk = trimSuggestion('测'.repeat(400))
    expect(cjk).toHaveLength(MAX_SUGGESTION_CHARS)
  })
})

describe('Suggester 缓存、并发与取消', () => {
  it('同一会话同一回答复用缓存，不重复调用模型', async () => {
    const generate = vi.fn(async () => '继续完成测试。')
    const suggester = new Suggester({ settings: () => settings(), source: () => source(), generate, error: () => {} })
    expect(await suggester.suggest('s1')).toBe('继续完成测试。')
    expect(await suggester.suggest('s1')).toBe('继续完成测试。')
    expect(generate).toHaveBeenCalledTimes(1)
    suggester.dispose()
  })

  it('同一回答的并发请求共享一次在途调用', async () => {
    const wait = gate()
    let calls = 0
    const suggester = new Suggester({
      settings: () => settings(), source: () => source(), error: () => {},
      generate: async () => { calls += 1; await wait.promise; return '继续完成测试。' },
    })
    const first = suggester.suggest('s1')
    const second = suggester.suggest('s1')
    await Promise.resolve()
    expect(calls).toBe(1)
    wait.release()
    await expect(first).resolves.toBe('继续完成测试。')
    await expect(second).resolves.toBe('继续完成测试。')
    suggester.dispose()
  })

  it('新的助手回答使用新键重新生成；旧键缓存不命中', async () => {
    const generate = vi.fn(async () => '继续完成测试。')
    let key = 'assistant-1'
    const suggester = new Suggester({ settings: () => settings(), source: () => source(key), generate, error: () => {} })
    await suggester.suggest('s1')
    key = 'assistant-2'
    await suggester.suggest('s1')
    expect(generate).toHaveBeenCalledTimes(2)
    suggester.dispose()
  })

  it('关闭输入建议或主开关时不调用模型', async () => {
    const generate = vi.fn(async () => '继续完成测试。')
    let current = settings({ inputSuggestions: false })
    const suggester = new Suggester({ settings: () => current, source: () => source(), generate, error: () => {} })
    expect(await suggester.suggest('s1')).toBeNull()
    current = settings({ enabled: false })
    expect(await suggester.suggest('s1')).toBeNull()
    expect(generate).not.toHaveBeenCalled()
    suggester.dispose()
  })

  it('生成期间关闭开关时丢弃结果且不缓存', async () => {
    const wait = gate()
    let current = settings()
    let calls = 0
    const suggester = new Suggester({
      settings: () => current, source: () => source(), error: () => {},
      generate: async () => { calls += 1; await wait.promise; return '继续完成测试。' },
    })
    const pending = suggester.suggest('s1')
    await Promise.resolve()
    current = settings({ inputSuggestions: false })
    wait.release()
    expect(await pending).toBeNull()
    current = settings()
    expect(await suggester.suggest('s1')).toBe('继续完成测试。')
    expect(calls).toBe(2)
    suggester.dispose()
  })

  it('NONE 结果缓存为无建议，不再次调用', async () => {
    const generate = vi.fn(async () => 'NONE')
    const suggester = new Suggester({ settings: () => settings(), source: () => source(), generate, error: () => {} })
    expect(await suggester.suggest('s1')).toBeNull()
    expect(await suggester.suggest('s1')).toBeNull()
    expect(generate).toHaveBeenCalledTimes(1)
    suggester.dispose()
  })

  it('失败不缓存，并报告错误；下一次请求可重试', async () => {
    const error = vi.fn()
    const generate = vi.fn(async () => { throw new Error('boom') })
    const suggester = new Suggester({ settings: () => settings(), source: () => source(), generate, error })
    expect(await suggester.suggest('s1')).toBeNull()
    expect(await suggester.suggest('s1')).toBeNull()
    expect(generate).toHaveBeenCalledTimes(2)
    expect(error).toHaveBeenCalledTimes(2)
    suggester.dispose()
  })

  it('超时会中止调用并返回 null，不把超时作为建议缓存', async () => {
    const error = vi.fn()
    let calls = 0
    let aborted = false
    const suggester = new Suggester({
      settings: () => settings(), source: () => source(), error,
      generate: (_options, _prompt, _settings, signal) => {
        calls += 1
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) }, { once: true })
        })
      },
    }, 30)
    expect(await suggester.suggest('s1')).toBeNull()
    expect(aborted).toBe(true)
    expect(error).not.toHaveBeenCalled()
    expect(calls).toBe(1)
    suggester.dispose()
  })

  it('forget 丢弃会话缓存并中止在途请求', async () => {
    const wait = gate()
    let aborted = false
    let calls = 0
    const suggester = new Suggester({
      settings: () => settings(), source: () => source(), error: () => {},
      generate: (_options, _prompt, _settings, signal) => {
        calls += 1
        signal.addEventListener('abort', () => { aborted = true }, { once: true })
        return wait.promise.then(() => '继续完成测试。')
      },
    })
    const pending = suggester.suggest('s1')
    await Promise.resolve()
    expect(calls).toBe(1)
    suggester.forget('s1')
    expect(aborted).toBe(true)
    expect(await pending).toBeNull()
    wait.release()
    expect(await suggester.suggest('s1')).toBe('继续完成测试。')
    expect(calls).toBe(2)
    suggester.dispose()
  })

  it('dispose 中止在途请求且之后不再调用模型', async () => {
    const wait = gate()
    let aborted = false
    const generate = vi.fn((_options: unknown, _prompt: unknown, _settings: unknown, signal: AbortSignal) => {
      signal.addEventListener('abort', () => { aborted = true }, { once: true })
      return wait.promise.then(() => '继续完成测试。')
    })
    const suggester = new Suggester({ settings: () => settings(), source: () => source(), generate, error: () => {} })
    const pending = suggester.suggest('s1')
    await Promise.resolve()
    suggester.dispose()
    expect(aborted).toBe(true)
    expect(await pending).toBeNull()
    wait.release()
    expect(await suggester.suggest('s1')).toBeNull()
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it('source 返回 undefined 时不调用模型', async () => {
    const generate = vi.fn(async () => '继续完成测试。')
    const suggester = new Suggester({ settings: () => settings(), source: () => undefined, generate, error: () => {} })
    expect(await suggester.suggest('s1')).toBeNull()
    expect(generate).not.toHaveBeenCalled()
    suggester.dispose()
  })
})

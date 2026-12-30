import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createUserMessage, createToolResultMessage, createAssistantMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { defaults, type Settings } from '../src/core/config.js'
import { emptyState, historyLimit, remember, restoreHistory, stateSchema, type SessionState, type State, type View } from '../src/core/state.js'
import { Engine } from '../src/host/engine.js'
import { workspace } from '../src/host/topics.js'

const note = 'learn: 已经提交的订单不会回滚。\ntag: Heads up\nsource: 已提交 37 行\nexplain: 已经写入数据库。'
const secondNote = 'learn: 订单表中没有去重约束。'
const rephrase = '**更简单的说明**\n用短句重新说明。'
const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '帮我批量导入订单。' }] })
const callId = ToolCallId('import')
const assistant = createAssistantMessage({ source: { provider: 'mock', model: 'a' }, content: [
  { type: 'reasoning', text: '内部推理内容' }, { type: 'tool-call', id: callId, name: 'importOrders', arguments: '{}' },
] })
const result = createToolResultMessage({ callId, isError: false, content: [{ type: 'text', text: '已提交 37 行，第 38 行失败。' }] })
const request: GenerateOptions = { provider: 'mock', model: 'a', messages: [user, assistant, result] }

const viewFixture = (id: string, shownAt: number, extra: Partial<View> = {}): View => ({
  id, kind: 'offer', line: `提醒 ${id}。`, tag: 'You should know', shownAt, promptsSurvived: 0, expanded: false, ...extra,
})

function setup(initial = emptyState(), replies: string[] = [], settings: Partial<Settings> = {}) {
  let saved = initial
  const engine = new Engine(initial, {
    now: Date.now, settings: () => ({ ...defaults, ...settings }),
    save: async next => { saved = stateSchema.parse(next) }, error: vi.fn(),
    workspace: id => workspace(id, 'D:/example/project-a'),
    frame: () => ({ turn: 1, step: 3 }),
    messages: () => request.messages,
    generate: async (_, prompt, _s, _a, meter) => {
      meter('start'); meter({ inputTokens: 40, outputTokens: 5 })
      return replies.shift() ?? 'learn: none'
    },
  })
  onTestFinished(() => engine.dispose())
  engine.presenceUpdate('s', 'c', true, 'zh-CN')
  const flush = async () => { await engine.settled(); await new Promise(r => setImmediate(r)); await engine.settled() }
  const read = () => engine.read('s')
  const step = async (step: number, turn = 1) => { engine.capture('s', turn, step, request); await flush(); return read() }
  return { engine, flush, read, step, state: () => saved }
}

describe('提示历史规则', () => {
  it('按首次展示时间倒序、按 ID 更新并保留最近 200 条', () => {
    let session: SessionState = { id: 's' }
    for (let index = 0; index < 205; index += 1) session = remember(session, viewFixture(`v${index}`, index))
    expect(session.history).toHaveLength(historyLimit)
    expect(session.history?.[0]?.id).toBe('v204')
    expect(session.history?.at(-1)?.id).toBe('v5')
    session = remember(session, viewFixture('v100', 100, { kind: 'explained', explanation: '**新解释**\n具体内容。' }))
    expect(session.history).toHaveLength(historyLimit)
    expect(session.history?.filter(item => item.id === 'v100')).toHaveLength(1)
    expect(session.history?.find(item => item.id === 'v100')?.explanation).toBe('**新解释**\n具体内容。')
    expect(session.history?.[0]?.id).toBe('v204')
    session = remember(session, { ...viewFixture('v100', 100), kind: 'explaining', expanded: true })
    expect(session.history?.find(item => item.id === 'v100')?.explanation).toBe('**新解释**\n具体内容。')
    expect(remember(session, { ...viewFixture('feedback', 999), kind: 'asked' })).toBe(session)
  })
  it('旧数据加载时从当前提醒和稍后看补齐历史，已有历史不覆盖', () => {
    const current = viewFixture('current', 300)
    const saved = viewFixture('saved', 100, { kind: 'explained', explanation: '**旧解释**\n保留内容。' })
    const restored = restoreHistory({ id: 's', view: current, later: [saved] })
    expect(restored.history?.map(item => item.id)).toEqual(['current', 'saved'])
    expect(restored.history?.[1]?.explanation).toBe('**旧解释**\n保留内容。')
    expect(restoreHistory(restored)).toBe(restored)
    expect(restoreHistory({ id: 'empty', view: { ...viewFixture('asked', 1), kind: 'asked' } }).history).toBeUndefined()
  })
})

describe('引擎提示历史', () => {
  it('新提醒、解释和稍后看共用历史，关闭后仍可读取并支持依据查询与重载恢复', async () => {
    const f = setup(emptyState(), [note, rephrase, secondNote], { maxRemindersPerTurn: 0 })
    const first = (await f.step(7)).view!
    expect((await f.read()).historyCount).toBe(1)
    expect(await f.engine.history('s')).toMatchObject([{
      id: first.id, line: first.line, tag: 'Heads up', explanation: '已经写入数据库。',
      turn: 1, step: 7, reference: expect.objectContaining({ role: 'tool', tool: 'importOrders' }),
    }])
    expect(await f.engine.action('s', first.id, 'expand')).toBe(true)
    expect(await f.engine.action('s', first.id, 'simple')).toBe(true)
    await f.flush()
    expect(await f.engine.history('s')).toHaveLength(1)
    expect((await f.engine.history('s'))[0]?.explanation).toBe(rephrase)
    await f.engine.action('s', first.id, 'later')
    expect((await f.read()).later).toHaveLength(1)
    expect(await f.engine.history('s')).toHaveLength(1)
    await f.engine.action('s', first.id, 'remove')
    expect((await f.read()).later).toEqual([])
    expect(await f.engine.history('s')).toHaveLength(1)
    expect(await f.engine.evidence('s', first.id)).toBe('已提交 37 行')
    const second = (await f.step(13)).view!
    expect(second.id).not.toBe(first.id)
    expect((await f.read()).historyCount).toBe(2)
    expect((await f.engine.history('s')).map(item => item.id)).toEqual([second.id, first.id])
    await f.engine.action('s', second.id, 'dismiss')
    expect((await f.read()).view?.kind).toBe('asked')
    const history = await f.engine.history('s')
    expect(history.map(item => item.id)).toEqual([second.id, first.id])
    expect(history[0]?.explanation).toBeUndefined()
    const reloaded = setup(f.state(), [])
    expect((await reloaded.read()).historyCount).toBe(2)
    expect(await reloaded.engine.history('s')).toEqual(history)
    expect(await reloaded.engine.evidence('s', first.id)).toBe('已提交 37 行')
  })
  it('升级补齐旧提醒与稍后看，会话销毁时清理历史', async () => {
    const legacyCurrent = viewFixture('legacy-current', 2000)
    const legacySaved = viewFixture('legacy-saved', 1000, { kind: 'explained', explanation: '**旧解释**\n保留内容。' })
    const initial: State = { ...emptyState(), sessions: [{ id: 's', view: legacyCurrent, later: [legacySaved] }] }
    const f = setup(initial, [note])
    expect((await f.engine.history('s')).map(item => item.id)).toEqual(['legacy-current', 'legacy-saved'])
    expect((await f.read()).historyCount).toBe(2)
    await f.engine.action('s', legacyCurrent.id, 'known')
    const offered = (await f.step(7)).view!
    expect((await f.engine.history('s')).map(item => item.id)).toEqual([offered.id, 'legacy-current', 'legacy-saved'])
    expect((await f.read()).historyCount).toBe(3)
    f.engine.endSession('s')
    await f.flush()
    expect(await f.engine.history('s')).toEqual([])
    expect((await f.read()).historyCount).toBe(0)
  })
})


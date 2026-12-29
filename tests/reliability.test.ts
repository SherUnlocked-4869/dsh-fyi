import { expect, it, vi, onTestFinished } from 'vitest'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { defaults, type Settings } from '../src/core/config.js'
import { parseProposal, parseExplanation, formatExplanation } from '../src/core/parser.js'
import { emptyState, type State } from '../src/core/state.js'
import { Engine } from '../src/host/engine.js'

const snapshot: GenerateOptions = { provider: 'test', model: 'test', messages: [] }
const offer = 'learn: 写入可能重复。'
function setup(reply = vi.fn(async () => offer)) {
  let saved = emptyState()
  let config: Settings = { ...defaults }
  const save = vi.fn(async (state: State) => { saved = structuredClone(state) })
  const engine = new Engine(saved, { save, generate: reply, now: Date.now, error: vi.fn(), settings: () => config })
  const visible = (show: boolean) => engine.presenceUpdate('s', 'client', show, 'zh-CN')
  visible(true)
  onTestFinished(() => engine.dispose())
  const flush = async () => { await engine.settled(); await new Promise(resolve => setImmediate(resolve)); await engine.settled() }
  const capture = (turn = 1, step = 7) => engine.capture('s', turn, step, snapshot)
  const pauseWrite = () => {
    const started = Promise.withResolvers<void>()
    const finished = Promise.withResolvers<void>()
    save.mockImplementationOnce(async next => { started.resolve(); await finished.promise; saved = structuredClone(next) })
    return { started: started.promise, finish: finished.resolve }
  }
  return { engine, capture, flush, visible, reply, pauseWrite, state: () => saved,
    config: (patch: Partial<Settings>) => { config = { ...config, ...patch } } }
}

it.each(['disable', 'hide', 'reopen', 'model', 'dispose', 'end', 'pause', 'mute', 'turn'])('存储写入时发生 %s 不发送旧请求，也不消耗预留次数', async mode => {
  const f = setup()
  const gate = f.pauseWrite()
  f.capture()
  await gate.started
  if (mode === 'disable') f.config({ enabled: false })
  if (mode === 'model') f.config({ modelMode: 'custom', provider: 'new', model: 'new' })
  if (mode === 'reopen' || mode === 'hide') f.visible(false)
  if (['reopen', 'model', 'disable'].includes(mode)) f.visible(true)
  if (mode === 'end') f.engine.endSession('s')
  if (mode === 'turn') f.engine.beginTurn('s', 2, 1)
  const control = mode === 'pause' || mode === 'mute' ? f.engine.control('s', mode, 1) : undefined
  const closing = mode === 'dispose' ? f.engine.dispose() : undefined
  gate.finish()
  await closing
  if (control) expect(await control).toBe(true)
  await f.flush()
  expect(f.reply).not.toHaveBeenCalled()
  expect(f.state().seen).toEqual([])
  expect(f.state().observations?.[0]?.checks ?? 0).toBe(0)
})
it('第一次生成要求工具后若已换模型，第二次不得继续向旧模型发起请求', async () => {
  let switchModel!: () => void
  const sent = vi.fn()
  const f = setup(vi.fn(async (_snapshot, _prompt, settings, _signal, meter) => {
    meter('start')
    sent(settings.model)
    switchModel()
    meter('start')
    sent(settings.model)
    return offer
  }))
  switchModel = () => f.config({ modelMode: 'custom', provider: 'new', model: 'new' })
  f.capture()
  await f.flush()
  expect(sent).toHaveBeenCalledTimes(1)
  expect((await f.engine.read('s')).status).toMatchObject({
    checks: 1, usage: { generations: 1, result: 'cancelled', reported: 0 },
  })
  expect(f.state().seen).toEqual([])
})

it('新轮开始后，旧手动观察等待上下文返回也不能覆盖新步骤', async () => {
  const data = Promise.withResolvers<{ turn: number; step: number; options: GenerateOptions }>()
  const generated = vi.fn(async () => offer)
  const engine = new Engine(emptyState(), { settings: () => defaults, now: Date.now, error: vi.fn(),
    save: async () => {}, current: () => data.promise, generate: generated })
  onTestFinished(() => engine.dispose())
  engine.presenceUpdate('s', 'browser', true)
  engine.track('s', { turn: 1, step: 1 })
  const pending = engine.control('s', 'manual', 1)
  engine.track('s', { turn: 2, step: 3 })
  data.resolve({ turn: 1, step: 1, options: snapshot })
  expect(await pending).toBe(false)
  expect((await engine.read('s')).status).toMatchObject({ turn: 2, step: 3, checks: 0 })
  expect(generated).not.toHaveBeenCalled()
})
it('保存解释中间态时离开，不启动模型', async () => {
  const f = setup()
  f.capture()
  await f.flush()
  const gate = f.pauseWrite()
  const action = f.engine.action('s', (await f.engine.read('s')).view!.id, 'expand')
  await gate.started
  f.visible(false)
  gate.finish()
  await action
  await f.flush()
  expect(f.reply).toHaveBeenCalledTimes(1)
})
it('恢复没有解释的提醒，快照缺失时可以只带回提醒，不沿用新轮的快照', async () => {
  const f = setup()
  f.capture()
  await f.flush()
  f.visible(false)
  f.visible(true)
  f.capture(2, 1)
  const state = await f.engine.read('s')
  expect(state.canExplain).toBe(false)
  expect(await f.engine.action('s', state.view!.id, 'expand')).toBe(false)
  expect(await f.engine.action('s', state.view!.id, 'chat')).toBe(true)
  expect(f.reply).toHaveBeenCalledTimes(1)
})
it.each(['failed', 'explained'])('新轮有效输入收纳 %s，下一次观察不被挡住', async kind => {
  const f = setup(vi.fn().mockResolvedValueOnce(offer).mockResolvedValueOnce(kind === 'failed' ? '' : '说明')
    .mockResolvedValueOnce('learn: 新提醒。'))
  f.capture()
  await f.flush()
  const id = (await f.engine.read('s')).view!.id
  await f.engine.action('s', id, 'expand')
  await f.flush()
  expect((await f.engine.read('s')).view?.kind).toBe(kind)
  f.engine.beginTurn('s', 2, 0)
  f.engine.beginTurn('s', 2, 1, false)
  f.capture(2)
  await f.flush()
  expect((await f.engine.read('s')).view?.line).toBe('新提醒。')
  expect(f.state().sessions[0]?.later?.[0]?.id).toBe(id)
})
it.each(['none。', 'NONE！', '无', '无需提醒。', '没有值得提醒的事项。'])('兼容中文无提醒 %s', marker => {
  expect(parseProposal('learn: ' + marker)).toEqual({ kind: 'none' })
  expect(parseProposal('learn: 无法自动恢复。').kind).toBe('line')
})
it('中英文结束标点不影响去重', async () => {
  const f = setup(vi.fn().mockResolvedValueOnce(offer).mockResolvedValueOnce('learn: 写入可能重复.'))
  f.capture()
  await f.flush()
  await f.engine.action('s', (await f.engine.read('s')).view!.id, 'known')
  f.capture(2)
  await f.flush()
  expect((await f.engine.read('s')).view).toBeUndefined()
})
it('草稿使用可见解释，丢弃第五块、控制序列和裁剪掉的正文', () => {
  const text = '# 主题\n\u001b[31m可见\u001b[0m\n' + '文'.repeat(4000) + '尾巴\n# 二\n# 三\n# 四\n# 隐藏'
  const draft = formatExplanation(parseExplanation(text))
  expect(draft).toContain('可见')
  expect(draft).not.toMatch(/隐藏|尾巴|31m/)
})

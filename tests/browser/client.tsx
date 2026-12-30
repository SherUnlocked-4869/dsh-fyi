import { createRoot } from 'react-dom/client'
import { useSyncExternalStore } from 'react'
import { apply } from '../../src/client/index.js'
import { defaults } from '../../src/core/config.js'
import type { HistoryEntry, View } from '../../src/core/state.js'

const pause = () => new Promise(resolve => setTimeout(resolve, 30))
const waitFor = async (check: () => unknown, message: string) => {
  for (let index = 0; index < 40; index += 1) {
    if (check()) return
    await pause()
  }
  throw new Error(message)
}
const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message) }
const gate = () => {
  let release!: () => void
  return { promise: new Promise<void>(resolve => { release = resolve }), release: () => release() }
}
async function fixture(demo = false) {
  let Card: any
  let SettingsPage: any
  let Toolbar: any
  let Suggestion: any
  const cleanups: (() => void)[] = []
  const formListeners = new Set<() => void>()
  const localeListeners = new Set<() => void>()
  let formState = { status: 'ready', writable: true, value: { ...defaults, enabled: true } }
  const english = demo && new URLSearchParams(location.search).get('lang') === 'en'
  let locale = { active: english ? 'en-US' : 'zh-CN' }
  let view: View | undefined = {
    id: 'test-note', kind: 'explained', line: '隔离测试提醒。', tag: 'You should know',
    explanation: '**说明标题**\n只测试客户端行为。', shownAt: Date.now(), promptsSurvived: 0, expanded: true, turn: 1, step: 7,
    reference: { role: 'tool', message: 'm1', block: 0, offset: 0, length: 8, digest: 'synthetic', step: 5, turn: 1, tool: 'importOrders' },
  }
  if (demo) view = { ...view, tag: 'Heads up', line: '直接重试导入，可能重复写入前 37 条订单。',
    explanation: '**为什么会重复？**\n前 37 条订单已提交，第 38 条才失败。整批重试会再次处理已入库的订单。\n**如何继续？**\n先核对已提交的订单编号，再从失败处继续，或按订单编号去重。' }
  if (english) view = { ...view, line: 'Retrying the entire import could duplicate the first 37 orders.',
    explanation: '**The earlier orders were saved**\nValidation failed on row 38, after the first 37 orders were committed. A full retry processes them again.\n**Resuming safely**\nCheck the saved order IDs, then resume at row 38 or skip existing IDs.' }
  const entry = (item: View): HistoryEntry => ({
    id: item.id, line: item.line, tag: item.tag, shownAt: item.shownAt,
    ...(item.explanation !== undefined ? { explanation: item.explanation } : {}),
    ...(item.turn !== undefined ? { turn: item.turn } : {}),
    ...(item.step !== undefined ? { step: item.step } : {}),
    ...(item.reference ? { reference: item.reference } : {}),
  })
  let history: HistoryEntry[] = [entry(view!),
    { id: 'older-note', line: '较早的提醒。', tag: 'You should know', explanation: '**较早的说明**\n较早的详细解释。', shownAt: Date.now() - 60_000, turn: 1, step: 3 }]
  const rememberHistory = (item: View) => { history = [entry(item), ...history.filter(row => row.id !== item.id)] }
  const requests: Record<string, unknown>[] = []
  let topics = { seen: ['最近展示的主题。', '另一个展示主题。'], known: ['已经了解的主题。'] }
  let topicsFail = false
  let saveFail = false
  let historyFail = false
  let actionGate: ReturnType<typeof gate> | undefined
  let pollGate: ReturnType<typeof gate> | undefined
  let holdPoll = false
  let input = { draft: '', attachmentIds: [] as string[], phase: 'plain', queue: [] as unknown[] }
  let allowInsertion = true
  let inserted = ''
  let submitted = 0
  let session = { running: false, subagent: null as null | object, removed: false }
  let currentSessionId = 'isolated-test'
  const suggestionRequests: Record<string, unknown>[] = []
  let suggestionReply: string | null = '继续完成测试并更新文档。'
  let suggestionFail = false
  let suggestionGate: ReturnType<typeof gate> | undefined
  let interval = 10_000
  let canExplain = true
  let later: View[] = []
  let muted = false
  let paused = false
  let reminders = 1
  const atReminderLimit = () => !demo && formState.value.maxRemindersPerTurn > 0 && reminders >= formState.value.maxRemindersPerTurn
  const response = () => ({
    enabled: formState.value.enabled, pollIntervalMs: interval, canExplain, ...(view ? { view: structuredClone(view) } : {}),
    historyCount: history.length,
    later: later.map(({ id, line }) => ({ id, line })),
    status: { turn: demo && !view ? 2 : 1, step: 7, next: !view && !paused && !muted && !atReminderLimit() ? 13 : undefined,
      reason: paused ? 'paused' : muted ? 'muted' : view ? 'active' : atReminderLimit() ? 'offered' : 'ready',
      reminders: demo && !view ? 0 : reminders, maxRemindersPerTurn: formState.value.maxRemindersPerTurn,
      maxChecksPerTurn: formState.value.maxChecksPerTurn, checks: reminders, manual: reminders - 1,
      paused, muted, scope: 'global', skip: 0, canManual: !view && !muted && !paused && !atReminderLimit(), canRewrite: canExplain,
      usage: { input: 4500, output: 36, generations: 2, explanations: demo && !view ? 0 : 1, reported: 1,
        result: demo && !view ? 'none' : 'offered', lastAt: 12345678 } },
  })
  Object.assign(globalThis, { __DSH_TRANSPORT__: { fetch: async (input: unknown, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    requests.push({ ...body, path: input })
    if (input === '/api/dsh-fyi/history') {
      if (historyFail) return Response.json({ error: 'failed' }, { status: 500 })
      return Response.json({ history: structuredClone(history) })
    }
    if (input === '/api/dsh-fyi/suggest') {
      suggestionRequests.push({ ...body })
      await suggestionGate?.promise
      if (suggestionFail) return Response.json({ error: 'failed' }, { status: 500 })
      return Response.json({ suggestion: suggestionReply })
    }
    if (input === '/api/dsh-fyi/topics') {
      if (topicsFail) return Response.json({}, { status: 500 })
      if (body.action === 'scopes') return Response.json(demo ? [{ id: 'example', label: 'orders · 3ca201' }] : [])
      if (body.action === 'clear') topics = { ...topics, [body.list]: [] }
      if (body.action === 'forget') topics = { seen: topics.seen.filter(line => line !== body.line), known: topics.known.filter(line => line !== body.line) }
      return Response.json(topics)
    }
    if (body.action) {
      await actionGate?.promise
      if (body.action === 'source') return Response.json({ quote: english ? '37 rows committed. Row 38 failed validation.' :
        demo ? '已提交 37 行，第 38 行校验失败。' : '测试依据，已提交 37 行。' })
      if (body.action === 'later' && view) { later.unshift(view); view = undefined }
      if (body.action === 'restore') view = later.shift()
      if (body.action === 'remove') later = []
      if (body.action === 'example' && view) { view = { ...view, explanation: '举例后的说明。' }; rememberHistory(view) }
      if (body.action === 'known' || body.action === 'chat-confirm') view = undefined
      return Response.json({ ...response(), accepted: true })
    }
    if (body.control) {
      paused = body.control === 'pause'
      muted = body.control === 'mute'
      if (body.control === 'manual') {
        reminders++
        view = { id: 'manual-result', kind: 'offer', tag: 'Heads up', line: '手动观察结果。', shownAt: Date.now(), promptsSurvived: 0, expanded: false }
        rememberHistory(view)
      }
      return Response.json({ ...response(), accepted: true })
    }
    const state = response()
    if (holdPoll && body.visible !== false) await pollGate?.promise
    return Response.json(state)
  } } })
  const form = {
    getSnapshot: () => formState,
    subscribe: listener => { formListeners.add(listener); return () => formListeners.delete(listener) },
    mutate: async operations => {
      if (saveFail) return false
      formState = { ...formState, value: { ...formState.value } }
      for (const operation of operations) formState.value[operation.path[0]] = operation.value
      formListeners.forEach(listener => listener())
      return true
    },
  }
  apply({
    effect: effect => { const cleanup = effect(); if (cleanup) cleanups.push(cleanup) },
    locale: { subscribe: listener => { localeListeners.add(listener); return () => localeListeners.delete(listener) }, getSnapshot: () => locale },
    slots: {
      inject: (_: unknown, register: () => void) => register(),
      register: (slot, component) => {
        if (slot.name === 'conversation.input.dock') Card = component
        else if (slot.name === 'conversation.input.right') Toolbar = component
        else if (slot.name === 'conversation.input.overlay') Suggestion = component
        else SettingsPage = component
      },
    },
    configForms: { get: () => form, whileServed: (_: unknown, register: () => void) => register() },
    remote: { models: { catalog: async () => ({ ok: true, value: {
      groups: ['Alpha', 'Beta'].map(name => ({ id: name.toLowerCase(), name,
        models: Array.from({ length: 5 }, (_, index) => ({ id: 'm' + index, name: 'Sample ' + index })) })), failures: [],
    } }) } },
  } as never)
  const card = createRoot(document.querySelector('#dock')!)
  const settings = createRoot(document.querySelector('#settings')!)
  const suggestionRoot = createRoot(document.querySelector('#overlay')!)
  const useInput = (selector: (value: typeof input) => unknown) => useSyncExternalStore(() => () => {}, () => selector(input))
  const useSession = (selector: (value: typeof session) => unknown) => useSyncExternalStore(() => () => {}, () => selector(session))
  const inputActions = { captureInsertion: () => ({}), insertText: (text: string) => { if (!allowInsertion) return false; inserted = text; return true }, submit: () => { submitted += 1 } }
  const render = () => {
    card.render(<><Toolbar sessionId={currentSessionId} /><Card sessionId={currentSessionId}
      useInput={useInput}
      inputActions={inputActions} /></>)
    suggestionRoot.render(<Suggestion sessionId={currentSessionId}
      useSession={useSession}
      useInput={useInput}
      inputActions={inputActions} />)
  }
  render()
  settings.render(<SettingsPage />)
  await pause()
  await pause()
  return {
    requests,
    refresh: async (next?: Partial<View>, available = true) => {
      if (next) view = { ...view!, ...next }
      canExplain = available
      document.dispatchEvent(new Event('visibilitychange'))
      await pause()
    },
    interval: (ms: number) => { interval = ms },
    panel: async () => { document.querySelector<HTMLButtonElement>('.dshysk-toolbar')!.click(); await pause() },
    enabled: async (value: boolean) => { await form.mutate([{ path: ['enabled'], value }]); await pause() },
    settings: () => formState.value,
    topics: () => structuredClone(topics),
    failTopics: value => { topicsFail = value },
    failSave: () => { saveFail = true },
    failHistory: (value: boolean) => { historyFail = value },
    preset: async (field: string, value: string) => {
      const select = document.querySelector<HTMLSelectElement>(`#settings select[id$="-${field}"]`)!
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await pause(); await pause()
    },
    search: async (selector: string, value: string) => {
      const input = document.querySelector<HTMLInputElement>(selector)!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await pause()
    },
    number: async (field: string, value: string) => {
      const select = document.querySelector<HTMLSelectElement>(`#settings select[id$="-${field}"]`)!
      const input = select.closest('.dshysk-setting-row')!.querySelector<HTMLInputElement>('input')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await pause()
      input.focus(); input.blur()
      await pause(); await pause()
    },
    clickSetting: async (label: string) => {
      const button = [...document.querySelectorAll<HTMLButtonElement>('#settings button')].find(button => (button.getAttribute('aria-label') ?? button.textContent) === label)
      assert(button, `没有找到设置按钮：${label}`)
      button!.click()
      await pause(); await pause()
    },
    language: () => document.querySelector<HTMLSelectElement>('#settings select')!,
    system: async value => { locale = { active: value }; localeListeners.forEach(listener => listener()); await pause(); await pause() },
    select: async value => {
      const select = document.querySelector<HTMLSelectElement>('#settings select')!
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await pause(); await pause()
    },
    click: async text => {
      const button = [...document.querySelectorAll<HTMLButtonElement>('#dock button')].find(button => button.textContent === text)
      assert(button, `没有找到按钮：${text}`)
      button!.click()
      await pause()
    },
    holdAction: () => { actionGate = gate() },
    releaseAction: async () => { actionGate?.release(); await pause(); await pause() },
    holdPoll: async () => { holdPoll = true; pollGate = gate(); document.dispatchEvent(new Event('visibilitychange')); await pause() },
    releasePoll: async () => { holdPoll = false; pollGate?.release(); await pause(); await pause() },
    input: async (patch: Partial<typeof input>) => { input = { ...input, ...patch }; render(); await pause() },
    session: async (patch: Partial<typeof session>) => { session = { ...session, ...patch }; render(); await pause(); await pause() },
    switchSession: async id => { currentSessionId = id; render(); await pause(); await pause() },
    suggestions: () => suggestionRequests,
    suggestionReply: (value: string | null) => { suggestionReply = value },
    failSuggestion: (value: boolean) => { suggestionFail = value },
    holdSuggestion: () => { suggestionGate = gate() },
    releaseSuggestion: async () => { suggestionGate?.release(); suggestionGate = undefined; await pause(); await pause() },
    submitted: () => submitted,
    setInputSuggestions: async (value: boolean) => { await form.mutate([{ path: ['inputSuggestions'], value }]); await pause() },
    denyInsertion: () => { allowInsertion = false },
    inserted: () => inserted,
    unmount: () => card.unmount(),
    dispose: () => { card.unmount(); settings.unmount(); suggestionRoot.unmount(); cleanups.forEach(cleanup => cleanup()) },
  }
}
const tests: [string, (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>][] = [
  ['工具栏查看计量、暂停、恢复和静默，手动观察使用当前轮次', async f => {
    await f.preset('maxRemindersPerTurn', '0')
    await f.click('已了解')
    await f.panel()
    const content = () => document.querySelector('.dshysk-panel')?.textContent
    assert(content()?.includes('部分用量') && content()?.includes('4,500'), '未显示部分用量')
    assert(content()?.includes('本轮提醒1 / 不限'), '未显示不限提醒')
    await f.click('本轮暂停')
    assert(content()?.includes('本轮已暂停'), '没有暂停')
    await f.click('恢复观察')
    await f.click('本会话静默')
    assert(content()?.includes('本会话已静默'), '未显示静默状态')
    await f.click('恢复观察')
    await f.click('手动观察一次')
    assert(f.requests.at(-1)?.control === 'manual' && f.requests.at(-1)?.turn === 1, '手动请求缺少轮次')
    assert(document.querySelector('.dshysk-summary')?.textContent === '手动观察结果。', '手动提醒没有出现')
  }],
  ['查看原文、重述、稍后看和恢复提醒', async f => {
    assert(!f.requests.some(item => item.action === 'source'), '不应预取原文')
    document.querySelector<HTMLButtonElement>('.dshysk-source button')!.click()
    await pause()
    assert(document.querySelector('.dshysk-quote')?.textContent?.includes('已提交 37 行'), '没有展示引用')
    document.querySelector<HTMLDetailsElement>('.dshysk-options')!.open = true
    await f.click('举个例子')
    assert(document.querySelector('.dshysk-explanation')?.textContent?.includes('举例后的说明'), '解释未更新')
    await f.click('稍后看')
    assert(!document.querySelector('.dshysk-card'), '提醒还在前台')
    await f.panel()
    await f.click('打开')
    assert(document.querySelector('.dshysk-explanation')?.textContent?.includes('举例后的说明'), '稍后看未保留解释')
    await f.click('稍后看')
    await f.panel()
    await f.click('移除')
    assert(!document.querySelector('.dshysk-later'), '没有移除记录')
  }],
  ['观察状态默认折叠本会话提示，展开后按需加载并逐条查看详情', async f => {
    await f.click('已了解')
    await f.panel()
    const section = document.querySelector<HTMLDetailsElement>('.dshysk-history')!
    assert(section && !section.open, '提示列表默认应折叠')
    assert(section.textContent?.includes('本会话提示 · 2'), '提示数量不正确')
    assert(!f.requests.some(item => item.path === '/api/dsh-fyi/history'), '折叠时不应加载提示记录')
    section.querySelector<HTMLElement>('summary')!.click()
    await pause(); await pause()
    assert(section.open, '列表没有展开')
    assert(f.requests.some(item => item.path === '/api/dsh-fyi/history' && item.sessionId === 'isolated-test'), '展开后未读取本会话提示')
    const items = [...section.querySelectorAll<HTMLDetailsElement>('.dshysk-history-item')]
    assert(items.length === 2 && items.every(item => !item.open), '提示列表数量或默认折叠不正确')
    assert(items[0]?.textContent?.includes('隔离测试提醒。') && items[1]?.textContent?.includes('较早的提醒。'), '提示列表顺序不正确')
    items[0]!.querySelector<HTMLElement>('summary')!.click()
    await pause()
    assert(items[0]!.open && items[0]!.textContent?.includes('说明标题') && items[0]!.textContent?.includes('只测试客户端行为'), '提醒详情未展开')
    assert(items[0]!.textContent?.includes('轮次 1') && items[0]!.textContent?.includes('步骤 7'), '详情缺少展示位置')
    items[1]!.querySelector<HTMLElement>('summary')!.click()
    await pause()
    assert(items[1]!.textContent?.includes('较早的详细解释'), '较早提示的解释未显示')
    assert(items[0]!.open, '打开另一条提示不应关闭当前详情')
    const source = items[0]!.querySelector<HTMLButtonElement>('.dshysk-source button')!
    assert(source, '提醒详情缺少依据入口')
    source.click()
    await pause(); await pause()
    assert(items[0]!.querySelector('.dshysk-quote')?.textContent?.includes('测试依据，已提交 37 行'), '历史提醒没有读取依据')
    assert(f.requests.some(item => item.action === 'source' && item.viewId === 'test-note'), '依据请求未携带历史提醒标识')
    document.querySelector<HTMLButtonElement>('.dshysk-panel .dshysk-collapse')!.click()
    await pause()
    await f.panel()
    assert(!document.querySelector<HTMLDetailsElement>('.dshysk-history')!.open, '重新打开面板后列表应恢复折叠')
    assert(!document.querySelector('.dshysk-history-item'), '折叠时不应保留已加载列表')
  }],
  ['提示记录加载失败可重试，并继续展示完整列表', async f => {
    f.failHistory(true)
    await f.panel()
    const section = document.querySelector<HTMLDetailsElement>('.dshysk-history')!
    section.querySelector<HTMLElement>('summary')!.click()
    await pause(); await pause()
    assert(section.textContent?.includes('提示记录加载失败'), '缺少加载失败提示')
    f.failHistory(false)
    section.querySelector<HTMLButtonElement>('.dshysk-history-state button')!.click()
    await pause(); await pause()
    assert(section.querySelectorAll('.dshysk-history-item').length === 2, '重试后未加载提示')
  }],
  ['主题搜索覆盖两个列表，筛选时不允许整表清空', async f => {
    await f.search('.dshysk-topics input[type=search]', '了解')
    assert(document.querySelectorAll('.dshysk-topic-list li').length === 1, '筛选结果不正确')
    assert(document.querySelector('.dshysk-topic-list li')?.textContent?.includes('已经了解'), '已了解记录没有参与搜索')
    assert(!document.querySelector('.dshysk-topic-row button[aria-label]'), '筛选时仍能误清整表')
    await f.search('.dshysk-topics input[type=search]', '')
    assert(document.querySelectorAll('.dshysk-topic-list li').length === 3, '取消搜索丢失记录')
  }],
  ['模型按提供方和名称筛选，重名模型保留提供方并显示发送范围', async f => {
    assert(document.querySelector('p[id$="-model-description"]')?.textContent?.includes('所选提供方'), '未提前提示发送范围')
    await f.search('.dshysk-model-picker input[type=search]', 'beta')
    const labels = [...document.querySelectorAll('select[id$="-model"] optgroup option')].map(option => option.textContent)
    assert(labels.length === 5 && labels.every(label => label?.includes('Beta /')), '提供方筛选不正确')
    await f.preset('model', JSON.stringify(['beta', 'm4']))
    assert(f.settings().model === 'm4' && f.settings().provider === 'beta', '选择了错误的提供方')
    await f.search('.dshysk-model-picker input[type=search]', 'Sample 1')
    assert(document.querySelectorAll('select[id$="-model"] optgroup option').length === 2, '重名项未分开')
  }],
  ['观察策略、工作区范围与单条忘记', async f => {
    await f.preset('schedule', 'manual')
    assert(!document.querySelector('select[id$="-checkEvery"]'), '仅手动不应显示步长')
    await f.preset('schedule', 'adaptive')
    await f.preset('topicScope', 'global')
    assert(f.settings().schedule === 'adaptive' && f.settings().topicScope === 'global', '新配置未保存')
    const item = document.querySelector<HTMLButtonElement>('.dshysk-topic-list button')!
    item.click()
    await pause()
    document.querySelector<HTMLButtonElement>('.dshysk-topic-confirm button')!.click()
    await pause()
    assert(f.topics().seen.length === 1 && f.topics().known.length === 1, '忘记越界')
    await f.preset('scope', 'shared')
    assert(f.requests.at(-1)?.scope === 'shared', '没有读取共享列表')
  }],
  ['隐藏和禁用后停止轮询，恢复时立即同步', async f => {
    const count = () => f.requests.filter(request => request.path === '/api/dsh-fyi').length
    const waitInterval = () => new Promise(resolve => setTimeout(resolve, 620))
    const previous = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    f.interval(500)
    await f.refresh()
    try {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      await f.refresh()
      const hidden = count()
      const closed = f.requests.at(-1)?.clientId
      await waitInterval()
      assert(count() === hidden && f.requests.at(-1)?.visible === false, '隐藏后仍持续轮询')
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      await f.refresh()
      assert(count() === hidden + 1 && f.requests.at(-1)?.visible, '返回后没有立即同步')
      assert(f.requests.at(-1)?.clientId !== closed, '迟到的离开通知可能使重新显示的会话离线')
      await f.enabled(false)
      const off = count()
      await waitInterval()
      assert(count() === off, '关闭后仍持续轮询')
      await f.enabled(true)
      assert(count() === off + 1, '开启后没有立即同步')
    } finally {
      if (previous) Object.defineProperty(document, 'visibilityState', previous)
      else Reflect.deleteProperty(document, 'visibilityState')
    }
  }],
  ['草稿只带回已展示的四块解释', async f => {
    await f.refresh({ explanation: '# 一\n可见\n# 二\n# 三\n# 四\n# 未展示的标题' })
    assert(!document.querySelector('#dock')?.textContent?.includes('未展示的标题'), '解释超出限制')
    await f.click('带回主会话')
    assert(f.inserted().includes('可见') && !f.inserted().includes('未展示的标题'), '草稿包含未展示内容')
  }],
  ['快照丢失时提供准确说明和仅带回提醒', async f => {
    await f.refresh({ kind: 'offer', expanded: false, explanation: undefined }, false)
    assert(document.querySelector('#dock')?.textContent?.includes('当前没有这条提醒所属轮次的上下文'), '缺少原因')
    await f.click('仅带回提醒')
    assert(f.inserted().includes('隔离测试提醒。'), '没有带回提醒')
  }],
  ['深浅主题切换时，所有下拉选项和模型分组使用配套的不透明底色和文字色', async () => {
    const settings = document.querySelector<HTMLElement>('.dshysk-settings')!
    const selects = settings.querySelectorAll('select')
    assert(selects.length >= 8 && settings.querySelector('optgroup'), '缺少下拉框或模型分组')
    for (const [scheme, surface, label] of [
      ['dark', 'rgb(44, 44, 46)', 'rgb(249, 250, 251)'],
      ['light', 'rgb(255, 255, 255)', 'rgb(15, 17, 21)'],
    ]) {
      settings.style.colorScheme = scheme
      settings.style.setProperty('--dsw-alias-bg-layer-2', surface)
      settings.style.setProperty('--dsw-alias-label-primary', label)
      for (const select of selects) {
        assert(getComputedStyle(select).colorScheme === scheme, select.id + ' 未跟随主题')
        assert(select.options.length > 0, select.id + ' 缺少选项')
        for (const item of select.querySelectorAll('option, optgroup')) {
          const style = getComputedStyle(item)
          assert(style.color === label && style.backgroundColor === surface, scheme + ' 下拉配色不匹配 ' + select.id)
        }
      }
    }
  }],
  ['步长预设和自定义整数自动保存；无效值不保存', async f => {
    await f.preset('checkEvery', '12')
    assert(f.settings().checkEvery === 12, '预设没有保存')
    await f.preset('checkEvery', 'custom'); await f.number('checkEvery', '8')
    assert(f.settings().checkEvery === 8, '自定义步长没有保存')
    for (const value of ['0', '1.5', '']) {
      await f.number('checkEvery', value)
      assert(f.settings().checkEvery === 8, '无效步长被保存')
      assert(document.querySelector('[aria-invalid="true"]'), '缺少无效值提示')
    }
  }],
  ['检查上限支持不限、预设和自定义；保存失败保留原配置', async f => {
    assert(f.settings().maxChecksPerTurn === 0, '默认不是不限')
    await f.preset('maxChecksPerTurn', '3')
    assert(f.settings().maxChecksPerTurn === 3, '上限预设未保存')
    await f.preset('maxChecksPerTurn', 'custom'); await f.number('maxChecksPerTurn', '7')
    assert(f.settings().maxChecksPerTurn === 7, '自定义上限未保存')
    await f.preset('maxChecksPerTurn', '0')
    assert(f.settings().maxChecksPerTurn === 0, '未切回不限')
    f.failSave(); await f.preset('maxChecksPerTurn', '1')
    assert(f.settings().maxChecksPerTurn === 0, '失败仍改变配置')
    assert(document.querySelector('#settings')?.textContent?.includes('设置未保存'), '缺少保存失败提示')
  }],
  ['观察状态展示两项独立上限，已达提醒上限时停用手动观察', async f => {
    await f.click('已了解')
    await f.panel()
    const panel = document.querySelector('.dshysk-panel')!
    assert(panel.textContent?.includes('本轮检查1 / 不限') && panel.textContent?.includes('本轮提醒1 / 1'), '检查和提醒次数不清晰')
    assert(panel.textContent?.includes('已达本轮提醒上限') && !panel.textContent?.includes('下次检查'), '上限原因不明确')
    assert(panel.querySelector<HTMLButtonElement>('button.dshysk-primary')?.disabled, '达到提醒上限仍能手动观察')
    await f.preset('maxRemindersPerTurn', '2')
    await f.refresh()
    assert(panel.textContent?.includes('本轮提醒1 / 2') && panel.textContent?.includes('下次检查'), '调高提醒上限后未恢复')
    assert(!panel.querySelector<HTMLButtonElement>('button.dshysk-primary')?.disabled, '未恢复手动观察')
  }],
  ['提醒上限可不限、预设和自定义，非法值或保存失败不改设置', async f => {
    const field = 'maxRemindersPerTurn'
    const menu = document.querySelector<HTMLSelectElement>('select[id$="-maxRemindersPerTurn"]')!
    assert(menu.labels?.[0].textContent === '每轮提醒次数上限' && menu.value === '1', '缺少默认的每轮一条')
    await f.preset('maxChecksPerTurn', '5')
    for (const n of [2, 3, 5, 1, 0]) {
      await f.preset(field, String(n))
      assert(f.settings()[field] === n && f.settings().maxChecksPerTurn === 5, '提醒次数与检查上限未独立保存')
    }
    await f.preset(field, 'custom')
    for (const value of ['-1', '1.5', '', '9007199254740992']) {
      await f.number(field, value)
      assert(f.settings()[field] === 0 && document.querySelector('[aria-invalid="true"]'), '无效提醒上限被保存')
    }
    await f.number(field, '7')
    assert(f.settings()[field] === 7, '自定义上限未保存')
    await f.preset('schedule', 'manual')
    assert(menu.isConnected, '仅手动模式缺少提醒上限')
    f.failSave()
    await f.preset(field, '0')
    assert(f.settings()[field] === 7 && menu.value === 'custom', '失败后未还原自定义上限')
    assert(menu.closest('.dshysk-setting-row')?.querySelector('[role="alert"]'), '保存失败未提示')
  }],
  ['主题列表展示原文；取消不清空，确认只清空所选列表', async f => {
    const summary = document.querySelector<HTMLDetailsElement>('.dshysk-topic-row details')!
    summary.open = true
    assert(summary.textContent?.includes('最近展示的主题。'), '未展示主题原文')
    await f.clickSetting('清空 · 已展示'); await f.clickSetting('取消')
    assert(f.topics().seen.length === 2, '取消仍清空')
    await f.clickSetting('清空 · 已展示'); await f.clickSetting('确认清空 · 已展示')
    assert(f.topics().seen.length === 0 && f.topics().known.length === 1, '清空影响另一类记录')
    assert(document.querySelector('.dshysk-card'), '清空移除了当前提醒')
    await f.clickSetting('清空 · 已了解'); await f.clickSetting('确认清空 · 已了解')
    assert(f.topics().known.length === 0, '已了解未清空')
  }],
  ['主题清空失败保留记录和确认入口，刷新可恢复', async f => {
    f.failTopics(true)
    await f.clickSetting('清空 · 已展示'); await f.clickSetting('确认清空 · 已展示')
    assert(f.topics().seen.length === 2, '失败仍清空')
    assert(document.querySelector('#settings')?.textContent?.includes('主题记录操作失败'), '缺少失败提示')
    f.failTopics(false); await f.clickSetting('刷新主题记录')
    assert(!document.querySelector('.dshysk-topic-confirm'), '刷新未关闭旧确认')
  }],
  ['英文窄屏菜单包含新设置且没有横向溢出', async f => {
    await f.select('en-US')
    const container = document.querySelector<HTMLElement>('#settings')!
    container.style.maxWidth = '320px'
    assert(container.textContent?.includes('Observation interval') && container.textContent?.includes('Topic history'), '英文文案缺失')
    const menu = container.querySelector<HTMLSelectElement>('select[id$="-maxRemindersPerTurn"]')!
    assert(menu.labels?.[0].textContent === 'Notes per turn' && menu.options[1].text === '1 note' && menu.options[2].text === '2 notes', '英文提醒上限缺失')
    assert(container.scrollWidth <= container.clientWidth, '窄屏横向溢出')
    container.style.maxWidth = ''
  }],
  ['默认跟随系统；系统切换同步更新界面和请求语言', async f => {
    assert(f.language().value === 'auto', '默认值不是 auto')
    assert(document.querySelector('#dock')?.textContent?.includes('已了解'), '中文界面缺失')
    await f.system('en-US')
    assert(document.querySelector('#dock')?.textContent?.includes('Understood'), '没有跟随英文系统')
    assert(f.requests.at(-1)?.locale === 'en-US', '没有传递英文语言')
  }],
  ['手动中文覆盖英文系统并保存设置', async f => {
    await f.system('en-US'); await f.select('zh-CN')
    assert(f.language().value === 'zh-CN', '中文设置未保存')
    assert(document.querySelector('#dock')?.textContent?.includes('已了解'), '没有切到中文')
    assert(f.requests.at(-1)?.locale === 'zh-CN', '请求语言未同步')
  }],
  ['手动英文覆盖中文系统；切回 auto 恢复中文', async f => {
    await f.select('en-US')
    assert(document.querySelector('#dock')?.textContent?.includes('Understood'), '没有切到英文')
    await f.select('auto')
    assert(document.querySelector('#dock')?.textContent?.includes('已了解'), '切回跟随系统没有生效')
  }],
  ['已了解完成后旧轮询不能复活提醒', async f => {
    f.holdAction(); await f.click('已了解'); await f.holdPoll(); await f.releaseAction()
    assert(!document.querySelector('.dshysk-card'), '动作完成后提醒未清除')
    await f.releasePoll()
    assert(!document.querySelector('.dshysk-card'), '旧轮询复活了提醒')
  }],
  ['已有草稿不发起带回请求，也不覆盖输入', async f => {
    await f.input({ draft: '保留用户草稿' }); await f.click('带回主会话')
    assert(!f.requests.some(request => request.action && request.path === '/api/dsh-fyi'), '已有草稿仍请求带回')
    assert(!f.inserted(), '草稿被覆盖')
  }],
  ['已有纯附件不请求带回，移除后允许重试', async f => {
    await f.input({ attachmentIds: ['image'] }); await f.click('带回主会话')
    assert(!f.requests.some(request => request.action === 'chat'), '已有附件仍请求带回')
    await f.input({ attachmentIds: [] }); await f.click('带回主会话')
    assert(f.inserted().includes('隔离测试提醒。'), '移除附件后未恢复带回')
  }],
  ['带回请求期间新增纯附件，不写入也不撤卡，移除附件后可重试', async f => {
    f.holdAction(); await f.click('带回主会话')
    await f.input({ attachmentIds: ['image'] }); await f.releaseAction()
    assert(!f.inserted(), '新增纯附件仍插入了提醒')
    assert(!f.requests.some(request => request.action === 'chat-confirm'), '存在附件时仍确认带回')
    assert(document.querySelector('.dshysk-card')?.textContent?.includes('输入已经变化'), '未保留提醒和输入变化提示')
    await f.input({ attachmentIds: [] }); await f.click('带回主会话')
    assert(f.inserted().includes('隔离测试提醒。'), '移除附件后无法重试')
    assert(f.requests.filter(request => request.action === 'chat-confirm').length === 1, '重试确认次数异常')
  }],
  ['仅带回提醒也会拒绝请求期间新增的附件', async f => {
    await f.refresh({ kind: 'offer', expanded: false, explanation: undefined }, false)
    f.holdAction(); await f.click('仅带回提醒')
    await f.input({ attachmentIds: ['image'] }); await f.releaseAction()
    assert(!f.inserted() && document.querySelector('.dshysk-card'), '仅带回提醒未保护附件')
    assert(!f.requests.some(request => request.action === 'chat-confirm'), '仅带回提醒误确认')
  }],
  ['等待时添加又移除附件，过期请求不能趁输入框空闲时写入', async f => {
    f.holdAction(); await f.click('带回主会话')
    await f.input({ attachmentIds: ['image'] }); await f.input({ attachmentIds: [] })
    await f.releaseAction()
    assert(!f.inserted() && document.querySelector('.dshysk-card'), '过期请求写入了草稿')
    assert(!f.requests.some(request => request.action === 'chat-confirm'), '过期请求仍确认带回')
  }],
  ['等待期间输入框进入命令状态，不向命令插入草稿', async f => {
    f.holdAction(); await f.click('带回主会话')
    await f.input({ phase: 'claimed' }); await f.releaseAction()
    assert(!f.inserted(), '输入框不再处于普通状态时仍写入')
    assert(!f.requests.some(request => request.action === 'chat-confirm'), '非普通状态仍确认带回')
  }],
  ['输入在请求期间变化时 CAS 拒绝，不确认带回', async f => {
    f.holdAction(); await f.click('带回主会话'); f.denyInsertion(); await f.releaseAction()
    assert(!f.inserted(), '变化后的输入被覆盖')
    assert(!f.requests.some(request => request.action === 'chat-confirm'), '插入失败仍确认带回')
  }],
  ['成功插入后才确认带回，并清除提醒', async f => {
    await f.click('带回主会话'); await pause()
    assert(f.inserted().includes('隔离测试提醒。'), '提醒没有写入输入')
    assert(f.requests.filter(request => request.action && request.path === '/api/dsh-fyi').map(request => request.action).join(',') === 'chat,chat-confirm', '两阶段顺序错误')
    assert(!document.querySelector('.dshysk-card'), '确认后提醒未清除')
  }],
  ['卸载后的迟到动作不能写入输入或提交确认', async f => {
    f.holdAction(); await f.click('带回主会话'); f.unmount(); await f.releaseAction()
    assert(!f.inserted(), '卸载后仍插入输入')
    assert(!f.requests.some(request => request.action === 'chat-confirm'), '卸载后仍确认带回')
  }],
  ['回答结束后显示输入建议，Tab 仅填入草稿且不发送', async f => {
    await f.session({ running: true }); await f.session({ running: false })
    await waitFor(() => document.querySelector('[data-dsh-fyi-suggestion]'), '回答结束后没有显示输入建议')
    const ghost = document.querySelector<HTMLElement>('[data-dsh-fyi-suggestion]')!
    assert(ghost.textContent?.includes('继续完成测试并更新文档。'), '建议文本不正确')
    assert(ghost.textContent?.includes('Tab'), '建议缺少 Tab 提示')
    assert(f.suggestions().length === 1 && f.suggestions()[0]?.sessionId === 'isolated-test', '请求未携带会话')
    assert(getComputedStyle(document.querySelector('#composer [data-composer-placeholder]')!).visibility === 'hidden', '建议显示时未隐藏占位文本')
    const editor = document.querySelector<HTMLElement>('#composer [data-composer-input]')!
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    await pause()
    assert(f.inserted() === '', '焦点不在输入框时仍接受建议')
    editor.focus()
    assert(document.activeElement === editor, '无法聚焦测试输入框')
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    editor.dispatchEvent(event)
    await pause()
    assert(event.defaultPrevented, 'Tab 没有拦截原生焦点切换')
    assert(f.inserted() === '继续完成测试并更新文档。', 'Tab 没有填入草稿')
    assert(f.submitted() === 0, '按 Tab 不应发送消息')
    assert(!document.querySelector('[data-dsh-fyi-suggestion]'), '接受后建议没有消失')
    assert(getComputedStyle(document.querySelector('#composer [data-composer-placeholder]')!).visibility === 'visible', '接受后没有恢复占位文本')
  }],
  ['Esc、输入、切会话与关闭开关都会取消建议', async f => {
    const show = async () => {
      await f.session({ running: true }); await f.session({ running: false })
      await waitFor(() => document.querySelector('[data-dsh-fyi-suggestion]'), '建议没有出现')
    }
    await show()
    const editor = document.querySelector<HTMLElement>('#composer [data-composer-input]')!
    editor.focus()
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    editor.dispatchEvent(escape)
    await pause()
    assert(escape.defaultPrevented && !document.querySelector('[data-dsh-fyi-suggestion]'), 'Esc 没有关闭建议')
    assert(f.inserted() === '' && f.submitted() === 0, 'Esc 不应写入或发送')
    await show()
    await f.input({ draft: '我自己写' })
    assert(!document.querySelector('[data-dsh-fyi-suggestion]'), '输入后建议仍在')
    assert(f.inserted() === '' && f.submitted() === 0, '输入不应接受建议')
    await f.input({ draft: '' })
    await show()
    await f.switchSession('another-session')
    assert(!document.querySelector('[data-dsh-fyi-suggestion]'), '切换会话后建议仍在')
    await f.session({ running: true }); await f.session({ running: false })
    await waitFor(() => document.querySelector('[data-dsh-fyi-suggestion]'), '新会话建议没有出现')
    await f.setInputSuggestions(false)
    assert(!document.querySelector('[data-dsh-fyi-suggestion]'), '关闭输入建议后仍在显示')
    await f.session({ running: true }); await f.session({ running: false })
    await pause(); await pause()
    assert(!document.querySelector('[data-dsh-fyi-suggestion]'), '关闭输入建议后仍生成建议')
    assert(f.suggestions().filter(request => request.sessionId === 'another-session').length === 1, '关闭后仍发起请求')
  }],
  ['已有草稿、附件、排队消息或非普通输入状态不显示建议', async f => {
    for (const patch of [{ draft: '已有草稿' }, { attachmentIds: ['image'] }, { queue: [{}] }, { phase: 'claimed' }]) {
      await f.input({ draft: '', attachmentIds: [], queue: [], phase: 'plain', ...patch })
      await f.session({ running: true }); await f.session({ running: false })
      await pause(); await pause()
      assert(!document.querySelector('[data-dsh-fyi-suggestion]'), '不空闲时显示建议：' + JSON.stringify(patch))
    }
    assert(f.suggestions().length === 0, '不空闲时仍发起建议请求')
  }],
  ['页面隐藏时延后请求，恢复可见后显示建议', async f => {
    const previous = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    try {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      await f.session({ running: true }); await f.session({ running: false })
      await pause(); await pause()
      assert(f.suggestions().length === 0 && !document.querySelector('[data-dsh-fyi-suggestion]'), '隐藏页面仍发起请求')
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
      await waitFor(() => document.querySelector('[data-dsh-fyi-suggestion]'), '恢复可见后没有显示建议')
      assert(f.suggestions().length === 1, '恢复可见后未请求建议')
    } finally {
      if (previous) Object.defineProperty(document, 'visibilityState', previous)
      else Reflect.deleteProperty(document, 'visibilityState')
    }
  }],
  ['建议请求失败不显示错误也不阻塞输入', async f => {
    f.failSuggestion(true)
    await f.session({ running: true }); await f.session({ running: false })
    await pause(); await pause(); await pause()
    assert(!document.querySelector('[data-dsh-fyi-suggestion]'), '失败时仍显示建议')
    assert(f.inserted() === '' && f.submitted() === 0, '失败建议不应影响输入')
    f.failSuggestion(false)
    await f.session({ running: true }); await f.session({ running: false })
    await waitFor(() => document.querySelector('[data-dsh-fyi-suggestion]'), '失败后的下一次回答没有建议')
  }],
  ['设置页提供输入建议开关，默认开启', async f => {
    const toggle = [...document.querySelectorAll<HTMLInputElement>('#settings input[type=checkbox]')]
      .find(element => element.getAttribute('aria-label') === '输入建议')!
    assert(toggle && toggle.checked, '缺少默认开启的输入建议开关')
    toggle.click()
    await pause(); await pause()
    assert(f.settings().inputSuggestions === false, '输入建议开关没有保存')
  }],
]
let preview: Awaited<ReturnType<typeof fixture>> | undefined
document.querySelector<HTMLButtonElement>('#run')!.onclick = async () => {
  preview?.dispose()
  preview = undefined
  const button = document.querySelector<HTMLButtonElement>('#run')!
  const output = document.querySelector('#results')!
  button.disabled = true
  output.removeAttribute('hidden')
  output.textContent = ''
  let passed = 0
  for (const [name, run] of tests) {
    const f = await fixture()
    try { await run(f); passed += 1; output.textContent += `通过：${name}\n` }
    catch (error) { output.textContent += `失败：${name}：${error instanceof Error ? error.message : error}\n` }
    finally { f.dispose() }
  }
  output.textContent += `${passed}/${tests.length} 通过`
  output.setAttribute('data-result', passed === tests.length ? 'passed' : 'failed')
  button.disabled = false
}

// 演示真实组件，配置只保存于当前页面，便于检查主题与窄屏布局。
document.querySelector<HTMLButtonElement>('#preview')!.onclick = async () => {
  preview?.dispose()
  preview = await fixture(true)
  document.querySelector('#results')!.setAttribute('hidden', '')
}
document.querySelector<HTMLSelectElement>('#theme')!.onchange = event => {
  document.documentElement.dataset.theme = (event.target as HTMLSelectElement).value
}
document.querySelector<HTMLSelectElement>('#width')!.onchange = event => {
  document.querySelector<HTMLElement>('#settings')!.style.maxWidth = (event.target as HTMLSelectElement).value
  document.querySelector<HTMLElement>('#dock')!.style.width = (event.target as HTMLSelectElement).value
}

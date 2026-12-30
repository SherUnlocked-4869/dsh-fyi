import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-api-settings-controller/remote'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ClientTransportHooks } from '@deepseek-ai/dsh-client-connection/client'
import { formatExplanation, parseExplanation } from '../core/parser.js'
import { defaults, languageOf, type Language, type Settings } from '../core/config.js'
import type { Scope, TopicList, Topics } from '../core/state.js'
import type { Control } from '../core/observation.js'
import { copy, type CopyKey } from './i18n.js'
import { createApi, createHistoryApi, createSourceApi, createSuggestionApi, createTopicsApi, type Fetch, type ResponseState } from './api.js'
import { createPanelStore, Evidence, Panel } from './controls.js'
import { styles } from './styles.js'
import { InputSuggestion } from './suggestion.js'

export const inject = ['slots', 'locale', 'configForms', 'remote', 'remote:models']

export function apply(ctx: Context): void {
  const globals = globalThis as typeof globalThis & { __DSH_TRANSPORT__?: ClientTransportHooks }
  const fetcher: Fetch = (input, init) => globals.__DSH_TRANSPORT__?.fetch
    ? globals.__DSH_TRANSPORT__.fetch(input, init ?? {}) : fetch(input, init)
  const api = createApi(fetcher)
  const topicsApi = createTopicsApi(fetcher)
  const source = createSourceApi(fetcher)
  const history = createHistoryApi(fetcher)
  const suggestionApi = createSuggestionApi(fetcher)
  const panels = createPanelStore()
  const useSettings = () => {
    const locale = useSyncExternalStore(listener => ctx.locale.subscribe(listener), () => ctx.locale.getSnapshot().active)
    const form = ctx.configForms.get<Settings>('dsh-fyi')
    const snapshot = useSyncExternalStore(listener => form.subscribe(listener), () => form.getSnapshot())
    const language = languageOf(snapshot.value?.language, locale)
    return { form, snapshot, language }
  }

  const Toolbar = ({ sessionId }: PropsRuntime<'conversation.input.right'>) => {
    const { language, snapshot } = useSettings()
    const panel = panels.usePanel(sessionId)
    if (snapshot.value?.enabled === false) return null
    return <button type="button" className="dshysk-toolbar" aria-expanded={panel.open}
      aria-label={copy(language, 'panelOpen')} title={copy(language, 'panelOpen')}
      onClick={() => panels.update(sessionId, { open: !panel.open })}>
      {panel.muted && <span aria-hidden="true">Ⅱ</span>}FYI{panel.count > 0 && <span>{panel.count}</span>}
    </button>
  }

  const SuggestionOverlay = (props: PropsRuntime<'conversation.input.overlay'>) => {
    const { language, snapshot } = useSettings()
    const enabled = snapshot.value?.enabled !== false && snapshot.value?.inputSuggestions !== false
    return <InputSuggestion {...props} enabled={enabled} language={language} request={suggestionApi} />
  }

  const Card = (props: PropsRuntime<'conversation.input.dock'>) => {
    const { language, snapshot } = useSettings()
    const enabled = snapshot.value?.enabled !== false
    const panel = panels.usePanel(props.sessionId)
    const closePanel = () => panels.update(props.sessionId, { open: false })
    const t = (key: CopyKey) => copy(language, key)
    const inputBlocked = props.useInput(input => input.phase !== 'plain' || input.attachmentIds.length > 0 || !!input.draft.trim())
    const inputRevision = useRef(0)
    // 纯附件不会改变宿主的文字版本。等待带回响应时，一旦输入框被占用就让这次插入失效。
    useLayoutEffect(() => {
      if (inputBlocked) inputRevision.current++
    }, [inputBlocked])
    const [state, setState] = useState<ResponseState>()
    const [message, setMessage] = useState('')
    const [busy, setBusy] = useState(false)
    const [offline, setOffline] = useState(false)
    const [collapsedId, setCollapsedId] = useState<string>()
    const focusOnReopen = useRef(false)
    const revision = useRef(0)
    const alive = useRef(true)
    const operations = useRef(new Set<AbortController>())
    const manualPending = useRef(false)
    useEffect(() => {
      if (!state) return
      panels.update(props.sessionId, { muted: !!(state.status?.muted || state.status?.paused), count: state.later?.length ?? 0 })
      if (manualPending.current && state.status?.reason !== 'checking') {
        manualPending.current = false
        if (state.view) panels.update(props.sessionId, { open: false })
      }
    }, [props.sessionId, state])
    useEffect(() => {
      if (!panel.open) return
      const outside = (event: PointerEvent) => {
        if (event.target instanceof Element && !event.target.closest('.dshysk-panel,.dshysk-toolbar')) panels.update(props.sessionId, { open: false })
      }
      document.addEventListener('pointerdown', outside)
      return () => document.removeEventListener('pointerdown', outside)
    }, [props.sessionId, panel.open])
    useEffect(() => {
      alive.current = true
      revision.current += 1
      setState(undefined)
      setMessage('')
      setBusy(false)
      setOffline(false)
      manualPending.current = false
      setCollapsedId(undefined)
      let clientId = crypto.randomUUID()
      let controller: AbortController | undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      let online = false
      const leave = () => {
        if (timer) clearTimeout(timer)
        controller?.abort()
        if (online) {
          void api({ sessionId: props.sessionId, clientId, visible: false }, AbortSignal.timeout(2000)).catch(() => {})
          // 隐藏通知可能迟到，重新显示的心跳须使用独立身份。
          clientId = crypto.randomUUID()
        }
        online = false
      }
      const poll = async () => {
        if (!enabled || document.visibilityState !== 'visible') { leave(); return }
        online = true
        const request = new AbortController()
        controller = request
        const current = revision.current
        let interval = 2000
        try {
          const next = await api({ sessionId: props.sessionId, clientId, visible: true, locale: language },
            AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]))
          if (!request.signal.aborted && alive.current && revision.current === current && operations.current.size === 0) {
            setState(next)
            setOffline(false)
          }
          interval = next.pollIntervalMs
        } catch { if (!request.signal.aborted && revision.current === current) setOffline(true) }
        finally {
          if (!request.signal.aborted && online) timer = setTimeout(poll, interval)
        }
      }
      const visibility = () => {
        if (timer) clearTimeout(timer)
        controller?.abort()
        void poll()
      }
      document.addEventListener('visibilitychange', visibility)
      void poll()
      return () => {
        alive.current = false
        revision.current += 1
        leave()
        operations.current.forEach(operation => operation.abort())
        operations.current.clear()
        panels.update(props.sessionId)
        document.removeEventListener('visibilitychange', visibility)
      }
    }, [props.sessionId, language, enabled])

    const act = async (action: string, savedId?: string, control?: Control) => {
      const view = state?.view
      if ((!view && !control && !savedId) || busy || operations.current.size) return
      if (action === 'chat' && inputBlocked) { setMessage(t('draft')); return }
      const initialInputRevision = inputRevision.current
      const span = action === 'chat' ? props.inputActions.captureInsertion() : undefined
      const controller = new AbortController()
      operations.current.add(controller)
      const current = ++revision.current
      setBusy(true)
      setMessage('')
      let inserted = false
      try {
        const body = control ? { control, turn: state?.status?.turn } : { action, viewId: savedId ?? view?.id }
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
        let next = await api({ sessionId: props.sessionId, ...body }, signal)
        if (!alive.current || revision.current !== current || controller.signal.aborted) return
        if (next.accepted !== true) {
          setState(next)
          setMessage(t(control ? 'controlFailed' : action === 'expand' && next.canExplain === false ? 'noContext' : 'stale'))
          return
        }
        if (action === 'restore') closePanel()
        if (control === 'manual') manualPending.current = true
        if (action === 'chat' && view) {
          if (next.view?.id !== view.id || next.view.explanation !== view.explanation || next.view.kind !== view.kind) {
            setState(next)
            setMessage(t('stale'))
            return
          }
          const note = [`${t(view.tag === 'Heads up' ? 'heads' : 'know')} · ${view.line}`, formatExplanation(blocks)].filter(Boolean).join('\n\n')
          const text = `${t('discuss')}\n\n${note.split('\n').map(line => `> ${line}`).join('\n')}\n\n`
          if (!span || initialInputRevision !== inputRevision.current || !props.inputActions.insertText(text, span)) {
            setMessage(t('changed'))
            return
          }
          inserted = true
          next = await api({ sessionId: props.sessionId, viewId: view.id, action: 'chat-confirm' }, signal)
          if (next.accepted !== true && alive.current && revision.current === current) setMessage(t('inserted'))
        }
        if (alive.current && revision.current === current) setState(next)
      } catch {
        if (alive.current && revision.current === current && !controller.signal.aborted) setMessage(t(inserted ? 'inserted' : 'error'))
      } finally {
        operations.current.delete(controller)
        if (alive.current && revision.current === current) {
          // 动作期间发出的旧轮询在动作结束后仍须失效。
          revision.current += 1
          setBusy(false)
        }
      }
    }
    const view = state?.enabled ? state.view : undefined
    const blocks = view?.kind === 'explained' ? parseExplanation(view.explanation ?? '') : []
    if (panel.open && enabled) return <div className="dshysk-anchor">
      <Panel state={state} language={language} busy={busy} close={closePanel} message={message} offline={offline}
        sessionId={props.sessionId} history={history} source={source}
        control={command => { void act('', undefined, command) }} saved={(action, id) => { void act(action, id) }} />
    </div>
    if (!view || !enabled) return null
    const unavailable = (view.kind === 'offer' || view.kind === 'failed') && state?.canExplain === false
    const label = t(view.tag === 'Heads up' ? 'heads' : 'know')
    const button = (key: CopyKey, action: string, primary = false) => <button className={primary ? 'dshysk-primary' : undefined} type="button" disabled={busy} onClick={() => { void act(action) }}>{t(key)}</button>
    return <div className="dshysk-anchor">
      {collapsedId === view.id ? <button className="dshysk-trigger" type="button" autoFocus aria-label={t('open')} aria-expanded="false" onClick={() => { focusOnReopen.current = true; setCollapsedId(undefined) }}>
        <span className="dshysk-mark" aria-hidden="true">i</span>{label}<span aria-hidden="true">↑</span>
      </button> : <aside className="dshysk-card" aria-label="FYI" onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); setCollapsedId(view.id) }
      }}>
        <div className="dshysk-header">
          <div className="dshysk-label"><span className="dshysk-mark" aria-hidden="true">i</span>{label}</div>
          {view.kind !== 'asked' && <button type="button" className="dshysk-save" disabled={busy} onClick={() => { void act('later') }}>{t('later')}</button>}
          <button className="dshysk-collapse" type="button" aria-label={t('collapse')} title={t('collapse')} ref={element => {
            if (element && focusOnReopen.current) { focusOnReopen.current = false; element.focus() }
          }} onClick={() => { setCollapsedId(view.id) }}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
          </button>
        </div>
        <div className="dshysk-content">
          {view.kind !== 'asked' && <p className="dshysk-summary" aria-live="polite">{view.line}</p>}
          {view.kind !== 'asked' && <Evidence key={view.id} view={view} sessionId={props.sessionId} source={source} language={language} />}
          {view.kind === 'explaining' && <p role="status">{t('waiting')}</p>}
          {unavailable ? <p role="status">{t('noContext')}</p> : view.kind === 'failed' && <p role="status">{t('failed')}</p>}
          {view.kind === 'explained' && <div className="dshysk-explanation">{blocks.map((block, index) =>
            <section key={index}>
              {block.title && <h4>{block.title}</h4>}
              {block.lead && <p>{block.lead}</p>}
              {block.sketch.length > 0 && <pre>{block.sketch.join('\n')}</pre>}
              {block.caption && <p>{block.caption}</p>}
            </section>)}</div>}
          {view.styleFailed && <p role="status" className="dshysk-status">{t('styleFailed')}</p>}
          {(view.kind === 'offer' || view.kind === 'explained') && <details key={view.id} className="dshysk-options" onToggle={event => {
            const section = event.currentTarget
            const content = section.parentElement
            if (section.open && content) content.scrollTop = content.scrollHeight
          }}>
            <summary>{t('options')}</summary>
            {view.kind === 'explained' && state?.status?.canRewrite && <>
              <p className="dshysk-status">{t('rewriteHint')}</p>
              <div className="dshysk-actions">{button('simple', 'simple')}{button('example', 'example')}{button('deeper', 'deeper')}</div>
            </>}
            {view.kind === 'explained' && state?.status?.canRewrite === false && <p className="dshysk-status">{t('rewriteMissing')}</p>}
            <div className="dshysk-actions">{button('share', 'share')}</div>
          </details>}
        </div>
        <div className="dshysk-actions">
          {view.kind === 'offer' && <>{unavailable ? button('chatNote', 'chat', true) : button('learn', 'expand', true)}{button('knew', 'known')}{button('dismiss', 'dismiss')}</>}
          {view.kind === 'explained' && <>{button('understood', 'known', true)}{button('chat', 'chat')}{button('dismiss', 'dismiss')}</>}
          {view.kind === 'failed' && <>{!unavailable && button('retry', 'expand', true)}{button('chatNote', 'chat')}{button('dismiss', 'dismiss')}</>}
          {view.kind === 'explaining' && button('dismiss', 'dismiss')}
          {view.kind === 'asked' && <><span>{t('feedback')}</span>{button('helpful', 'helpful')}{!view.expanded && button('irrelevant', 'irrelevant')}{button('unclear', 'unclear')}</>}
        </div>
        {message && <p className="dshysk-status" role="status">{message}</p>}
      </aside>}
    </div>
  }

  const Dock = (props: PropsRuntime<'conversation.input.dock'>) => <Card key={props.sessionId} {...props} />

  const NumberSetting = (props: { id: string; label: string; value: number; minimum: number; presets: number[];
    unit: 'steps' | 'checks' | 'notes'; language: Language; busy: boolean; save: (value: number) => void }) => {
    const t = (key: CopyKey) => copy(props.language, key)
    const singular = { steps: 'step', checks: 'check', notes: 'note' } as const
    const [editing, setEditing] = useState(false)
    const custom = editing || !props.presets.includes(props.value)
    const [draft, setDraft] = useState(String(props.value))
    const [invalid, setInvalid] = useState(false)
    useEffect(() => { setDraft(String(props.value)); setInvalid(false); setEditing(false) }, [props.value])
    const commit = () => {
      const value = draft.trim() ? Number(draft) : NaN
      if (!Number.isSafeInteger(value) || value < props.minimum) { setInvalid(true); return }
      setInvalid(false)
      if (value !== props.value) props.save(value)
    }
    return <div className="dshysk-number-controls">
      <div className="dshysk-select-wrap">
        <select id={props.id} aria-describedby={`${props.id}-description`} value={custom ? 'custom' : props.value} disabled={props.busy} onChange={event => {
          const next = event.target.value
          setInvalid(false)
          setEditing(next === 'custom')
          if (next !== 'custom') {
            setDraft(String(props.value))
            props.save(Number(next))
          }
        }}>
          {props.presets.map(value => <option key={value} value={value}>{value === 0 ? t('unlimited') : `${value} ${t(value === 1 ? singular[props.unit] : props.unit)}`}</option>)}
          <option value="custom">{t('custom')}</option>
        </select>
        <svg className="dshysk-select-chevron" aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" /></svg>
      </div>
      {custom && <input className="dshysk-number-input" type="number" inputMode="numeric" min={props.minimum} max={Number.MAX_SAFE_INTEGER} step="1"
        aria-label={`${props.label} · ${t('custom')}`} aria-describedby={`${props.id}-description${invalid ? ` ${props.id}-error` : ''}`}
        aria-invalid={invalid} value={draft} disabled={props.busy} onChange={event => { setDraft(event.target.value); setInvalid(false) }}
        onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />}
      {invalid && <p id={`${props.id}-error`} className="dshysk-setting-description" role="alert">{t('integerError')}</p>}
    </div>
  }

  const TopicSettings = ({ language, isolated }: { language: Language; isolated: boolean }) => {
    const t = (key: CopyKey) => copy(language, key)
    const id = useId()
    const [topics, setTopics] = useState<Topics>()
    const [scopes, setScopes] = useState<Scope[]>([])
    const [scope, setScope] = useState('global')
    const [search, setSearch] = useState('')
    const query = search.trim().toLowerCase()
    const [forget, setForget] = useState<string>()
    const [busy, setBusy] = useState(true)
    const [confirm, setConfirm] = useState<TopicList>()
    const [message, setMessage] = useState<CopyKey | ''>('')
    const operation = useRef<AbortController | undefined>(undefined)
    const run = async (list?: TopicList, requested = scope, line?: string) => {
      const controller = new AbortController()
      operation.current?.abort()
      operation.current = controller
      setBusy(true)
      setMessage('')
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
        let target = requested
        if (!list && !line) {
          const available = await topicsApi.scopes(signal)
          if (controller.signal.aborted) return
          setScopes(available)
          if (!target || (target !== 'global' && target !== 'shared' && !available.some(item => item.id === target))) {
            target = isolated ? available[0]?.id ?? 'global' : 'global'
          }
          if (target !== scope) {
            setTopics(undefined)
            setScope(target)
            setSearch('')
            setForget(undefined)
            setConfirm(undefined)
          }
        }
        const result = await topicsApi(line ? { action: 'forget', scope: target, line }
          : list ? { action: 'clear', list, scope: target } : { action: 'read', scope: target }, signal)
        if (controller.signal.aborted) return
        setTopics(result)
        setForget(undefined)
        setConfirm(undefined)
        setMessage(list ? 'topicsCleared' : '')
      } catch { if (!controller.signal.aborted) setMessage('topicsError') }
      finally { if (!controller.signal.aborted) setBusy(false) }
    }
    useEffect(() => { void run(undefined, ''); return () => operation.current?.abort() }, [isolated])
    return <section className="dshysk-topics" aria-labelledby={`${id}-title`}>
      <div className="dshysk-topics-heading">
        <h4 id={`${id}-title`}>{t('topics')}</h4>
        <button className="dshysk-text-button" type="button" disabled={busy} onClick={() => { void run() }}>{t('refreshTopics')}</button>
      </div>
      <p className="dshysk-setting-description">{t('topicsHint')}</p>
      <div className="dshysk-select-wrap dshysk-scopes">
        <select id={`${id}-scope`} aria-label={t('scopeList')} value={scope} disabled={busy} onChange={event => { void run(undefined, event.target.value) }}>
          {scopes.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          <option value="global">{t('legacy')}</option>
          <option value="shared">{t('shared')}</option>
        </select>
        <svg className="dshysk-select-chevron" aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" /></svg>
      </div>
      {(query || topics && (topics.seen.length > 0 || topics.known.length > 0)) && <input type="search" className="dshysk-search"
        aria-label={t('searchTopics')} placeholder={t('searchTopics')} value={search} onChange={event => {
          setSearch(event.target.value); setConfirm(undefined); setForget(undefined)
        }} />}
      {(['seen', 'known'] as const).filter(list => scope !== 'shared' || list === 'known').map(list => {
        const matches = topics?.[list].filter(line => line.toLowerCase().includes(query))
        return <div className="dshysk-topic-group" key={scope + list + !!query}>
          <div className="dshysk-topic-row">
            <details open={query ? true : undefined}>
              <summary>{t(list)}<span className="dshysk-topic-count">{matches?.length ?? '—'}</span></summary>
              {matches?.length ? <ol className="dshysk-topic-list">{matches.reverse().map((topic, index) => <li key={index}>{topic}
                <button type="button" className="dshysk-text-button" disabled={busy}
                  onClick={() => { setForget(topic); setConfirm(undefined) }}>{t('forget')}</button>
              </li>)}</ol>
                : <p className="dshysk-topic-empty">{t(busy ? 'topicsLoading' : !topics && message === 'topicsError' ? 'topicsError' : query ? 'noMatches' : 'emptyTopics')}</p>}
            </details>
            {!query && <button className="dshysk-text-button" type="button" aria-label={`${t('clear')} · ${t(list)}`} disabled={busy || !topics?.[list].length}
              onClick={() => { setConfirm(list); setForget(undefined); setMessage('') }}>{t('clear')}</button>}
          </div>
          {confirm === list && <div className="dshysk-topic-confirm" role="group" aria-label={`${t('confirmClear')} · ${t(list)}`}>
            <p className="dshysk-setting-description">{t('clearHint')}</p>
            <div>
              <button className="dshysk-text-button" type="button" disabled={busy} onClick={() => { void run(list) }}>{t('confirmClear')} · {t(list)}</button>
              <button className="dshysk-text-button" type="button" disabled={busy} onClick={() => { setConfirm(undefined) }}>{t('cancel')}</button>
            </div>
          </div>}
        </div>
      })}
      {forget && <div className="dshysk-topic-confirm" role="group" aria-label={t('forget')}>
        <p className="dshysk-setting-description">{t('forgetHint')}</p><p>{forget}</p>
        <div>
          <button className="dshysk-text-button" type="button" disabled={busy} onClick={() => { void run(undefined, scope, forget) }}>{t('forget')}</button>
          <button className="dshysk-text-button" type="button" disabled={busy} onClick={() => setForget(undefined)}>{t('cancel')}</button>
        </div>
      </div>}
      <p className="dshysk-settings-status" role="status">{busy ? t('topicsLoading') : message ? t(message) : ''}</p>
    </section>
  }

  const SettingsPage = () => {
    const { form, snapshot, language } = useSettings()
    const t = (key: CopyKey) => copy(language, key)
    const id = useId()
    const [catalog, setCatalog] = useState<ModelCatalog>()
    const [modelSearch, setModelSearch] = useState('')
    const [failedField, setFailedField] = useState('')
    const errorFor = (field: string) => failedField === field
      ? <span role="alert" className="dshysk-save-error">{t('settingsError')}</span> : null
    const [catalogLoading, setCatalogLoading] = useState(true)
    const [message, setMessage] = useState<CopyKey | ''>('')
    const [busy, setBusy] = useState(false)
    const mounted = useRef(true)
    const load = async () => {
      setCatalogLoading(true)
      try {
        const result = await ctx.remote.models.catalog()
        if (!mounted.current) return
        if (!result.ok) { setMessage('catalogError'); return }
        setCatalog(result.value)
        setMessage(result.value.failures.length ? 'catalogError' : '')
      } catch { if (mounted.current) setMessage('catalogError') }
      finally { if (mounted.current) setCatalogLoading(false) }
    }
    useEffect(() => { mounted.current = true; void load(); return () => { mounted.current = false } }, [])
    const save = async (operations: Parameters<typeof form.mutate>[0]) => {
      setBusy(true)
      setFailedField('')
      const field = String(operations.at(-1)?.path[0] ?? '')
      let ok = false
      try { ok = !!await form.mutate(operations) }
      catch { ok = false }
      if (mounted.current) {
        setFailedField(ok ? '' : field)
        setMessage(ok ? 'saved' : 'settingsError')
        setBusy(false)
      }
    }
    if (snapshot.status === 'loading') return <p className="dshysk-settings-message" role="status">{t('loading')}</p>
    if (!snapshot.value || !snapshot.writable) return <p className="dshysk-settings-message" role="status">{t('unavailable')}</p>
    const value = snapshot.value
    const selected = value.modelMode === 'follow' ? 'follow' : JSON.stringify([value.provider, value.model])
    const search = modelSearch.trim().toLowerCase()
    const groups = catalog?.groups.map(group => ({ ...group, models: group.models.filter(model =>
      [group.name, group.id, model.name, model.id].join(' ').toLowerCase().includes(search)) })).filter(group => group.models.length)
    const found = groups?.some(group => group.id === value.provider && group.models.some(model => model.id === value.model))
    const manyModels = (catalog?.groups.reduce((count, group) => count + group.models.length, 0) ?? 0) > 8
    return <section className="dshysk-settings" aria-labelledby={`${id}-title`}>
      <header className="dshysk-settings-header">
        <h3 id={`${id}-title`}>FYI</h3>
        <p>{t('settingsIntro')}</p>
      </header>
      <div className="dshysk-settings-rows">
        <label className="dshysk-setting-row dshysk-setting-toggle">
          <span className="dshysk-setting-copy">
            <span className="dshysk-setting-title">{t('enabled')}</span>
            <span className="dshysk-setting-description" id={`${id}-enabled-description`}>{t('usage')}</span>
            {errorFor('enabled')}
          </span>
          <input className="dshysk-switch" type="checkbox" role="switch" aria-label={t('enabled')} aria-describedby={`${id}-enabled-description`}
            checked={value.enabled} disabled={busy} onChange={event => { void save([{ op: 'set', path: ['enabled'], value: event.target.checked }]) }} />
        </label>
        <label className="dshysk-setting-row dshysk-setting-toggle">
          <span className="dshysk-setting-copy">
            <span className="dshysk-setting-title">{t('inputSuggestions')}</span>
            <span className="dshysk-setting-description" id={`${id}-suggestions-description`}>{t('inputSuggestionsHint')}</span>
            {errorFor('inputSuggestions')}
          </span>
          <input className="dshysk-switch" type="checkbox" role="switch" aria-label={t('inputSuggestions')} aria-describedby={`${id}-suggestions-description`}
            checked={value.inputSuggestions !== false} disabled={busy} onChange={event => { void save([{ op: 'set', path: ['inputSuggestions'], value: event.target.checked }]) }} />
        </label>
        <div className="dshysk-setting-row">
          <div className="dshysk-setting-copy">
            <label className="dshysk-setting-title" htmlFor={`${id}-language`}>{t('language')}</label>
            <p className="dshysk-setting-description" id={`${id}-language-description`}>{t('languageHint')}</p>
            {errorFor('language')}
          </div>
          <div className="dshysk-select-wrap">
            <select id={`${id}-language`} aria-describedby={`${id}-language-description`} value={value.language ?? 'auto'} disabled={busy} onChange={event => {
              void save([{ op: 'set', path: ['language'], value: event.target.value }])
            }}>
              <option value="auto">{t('system')}</option>
              <option value="zh-CN">中文</option>
              <option value="en-US">English</option>
            </select>
            <svg className="dshysk-select-chevron" aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" /></svg>
          </div>
        </div>
        <div className="dshysk-setting-row">
          <div className="dshysk-setting-copy">
            <label className="dshysk-setting-title" htmlFor={`${id}-model`}>{t('model')}</label>
            <p className="dshysk-setting-description" id={`${id}-model-description`}>{value.modelMode === 'custom' ? t('customHint') : t('modelHint')}</p>
            {errorFor('modelMode')}
          </div>
          <div className="dshysk-model-picker">
            {(manyModels || modelSearch) && <input type="search" className="dshysk-search" value={modelSearch}
              placeholder={t('searchModels')} aria-label={t('searchModels')} onChange={event => setModelSearch(event.target.value)} />}
            {search && !groups?.length && <span role="status" className="dshysk-setting-description">{t('noMatches')}</span>}
            <div className="dshysk-model-controls">
              <div className="dshysk-select-wrap">
                <select id={`${id}-model`} aria-describedby={`${id}-model-description`} value={selected} disabled={busy} onChange={event => {
                  setModelSearch('')
                  if (event.target.value === 'follow') void save([{ op: 'set', path: ['modelMode'], value: 'follow' }])
                  else {
                    const [provider, model] = JSON.parse(event.target.value) as [string, string]
                    void save([{ op: 'set', path: ['provider'], value: provider }, { op: 'set', path: ['model'], value: model }, { op: 'set', path: ['modelMode'], value: 'custom' }])
                  }
                }}>
                  <option value="follow">{t('follow')}</option>
                  {value.modelMode === 'custom' && !found && <option value={selected}>{value.provider} / {value.model}</option>}
                  {groups?.map(group => <optgroup key={group.id} label={group.name}>{group.models.map(model => <option key={model.id} value={JSON.stringify([group.id, model.id])}>{group.name} / {model.name}</option>)}</optgroup>)}
                </select>
                <svg className="dshysk-select-chevron" aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" /></svg>
              </div>
              <button className="dshysk-refresh" type="button" disabled={catalogLoading} aria-label={t(catalogLoading ? 'refreshing' : 'refresh')}
                title={t(catalogLoading ? 'refreshing' : 'refresh')} onClick={() => { void load() }}>
                <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M15.5 7A6 6 0 0 0 5 5.5L3 8m0-4v4h4m-2.5 5A6 6 0 0 0 15 14.5l2-2.5m0 4v-4h-4" /></svg>
              </button>
            </div>
          </div>
        </div>
        {([
          { field: 'schedule', hint: 'scheduleHint', choices: [['fixed', 'fixed'], ['adaptive', 'adaptive'], ['manual', 'manualOnly']] },
          { field: 'topicScope', hint: 'scopeHint', choices: [['workspace', 'workspace'], ['global', 'global']] },
        ] as const).map(setting => <div key={setting.field} className="dshysk-setting-row">
          <div className="dshysk-setting-copy">
            <label className="dshysk-setting-title" htmlFor={`${id}-${setting.field}`}>{t(setting.field)}</label>
            <p className="dshysk-setting-description" id={`${id}-${setting.field}-description`}>{t(setting.hint)}</p>
            {errorFor(setting.field)}
          </div>
          <div className="dshysk-select-wrap">
            <select id={`${id}-${setting.field}`} aria-describedby={`${id}-${setting.field}-description`} disabled={busy}
              value={value[setting.field] ?? defaults[setting.field]}
              onChange={event => { void save([{ op: 'set', path: [setting.field], value: event.target.value }]) }}>
              {setting.choices.map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
            </select>
            <svg className="dshysk-select-chevron" aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" /></svg>
          </div>
        </div>)}
        {([
          { field: 'checkEvery', label: 'interval', hint: 'intervalHint', minimum: 1, presets: [6, 12, 18], unit: 'steps' },
          { field: 'maxChecksPerTurn', label: 'limit', hint: 'limitHint', minimum: 0, presets: [0, 1, 3, 5], unit: 'checks' },
          { field: 'maxRemindersPerTurn', label: 'reminderLimit', hint: 'reminderLimitHint', minimum: 0, presets: [0, 1, 2, 3, 5], unit: 'notes' },
        ] as const).filter(setting => setting.field !== 'checkEvery' || value.schedule !== 'manual').map(setting => <div className="dshysk-setting-row" key={setting.field}>
          <div className="dshysk-setting-copy">
            <label className="dshysk-setting-title" htmlFor={`${id}-${setting.field}`}>{t(setting.label)}</label>
            <p className="dshysk-setting-description" id={`${id}-${setting.field}-description`}>{t(setting.hint)}</p>
            {errorFor(setting.field)}
          </div>
          <NumberSetting id={`${id}-${setting.field}`} label={t(setting.label)} value={value[setting.field] ?? defaults[setting.field]}
            minimum={setting.minimum} presets={[...setting.presets]} unit={setting.unit} language={language} busy={busy}
            save={next => { void save([{ op: 'set', path: [setting.field], value: next }]) }} />
        </div>)}
      </div>
      <p className="dshysk-settings-status" role="status">{t(message || 'autosave')}</p>
      <TopicSettings language={language} isolated={value.topicScope !== 'global'} />
    </section>
  }
  ctx.effect(() => {
    const element = document.createElement('style')
    element.textContent = styles
    document.head.append(element)
    return () => element.remove()
  })
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({ name: 'conversation.input.dock', id: 'dsh-fyi', order: 70 }, Dock))
  ctx.slots.inject('conversation.input.right', () => ctx.slots.register({ name: 'conversation.input.right', id: 'dsh-fyi', order: 70 }, Toolbar))
  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({ name: 'conversation.input.overlay', id: 'dsh-fyi', order: 70 }, SuggestionOverlay))
  ctx.slots.inject('settings.section', () => ctx.configForms.whileServed(['dsh-fyi'], () => ctx.slots.register({ name: 'settings.section', id: 'dsh-fyi', order: 66, label: 'FYI' }, SettingsPage)))
}

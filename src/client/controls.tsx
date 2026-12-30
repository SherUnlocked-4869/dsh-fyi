import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Language } from '../core/config.js'
import type { Control, Outcome, Status } from '../core/observation.js'
import { parseExplanation } from '../core/parser.js'
import type { HistoryEntry, View } from '../core/state.js'
import type { HistoryApi, ResponseState, createSourceApi } from './api.js'
import { copy, type CopyKey } from './i18n.js'

const reasons: Record<Status['reason'], CopyKey> = {
  waiting: 'statusWaiting', checking: 'statusChecking', explaining: 'statusExplaining',
  active: 'statusActive', offered: 'statusOffered', limit: 'statusLimit', paused: 'statusPaused',
  muted: 'statusMuted', backoff: 'statusBackoff', manual: 'statusManual', ready: 'statusReady',
}
const results: Record<Outcome, CopyKey> = {
  none: 'resultNone', duplicate: 'resultDuplicate', offered: 'resultOffered',
  invalid: 'resultInvalid', error: 'resultError', cancelled: 'resultCancelled',
}

// 工具栏和输入框上方的浮层来自两个宿主插槽，共享轻量显示状态，只有浮层轮询。
export function createPanelStore() {
  const entries = new Map<string, { open: boolean; muted: boolean; count: number }>()
  const listeners = new Set<() => void>()
  const empty = { open: false, muted: false, count: 0 }
  const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
  const update = (id: string, change?: Partial<typeof empty>) => {
    const previous = entries.get(id) ?? empty
    const next = change && { ...previous, ...change }
    if (next && next.open === previous.open && next.muted === previous.muted && next.count === previous.count) return
    if (next) entries.set(id, next)
    else entries.delete(id)
    listeners.forEach(fn => fn())
  }
  return { update, usePanel: (id: string) => useSyncExternalStore(subscribe, () => entries.get(id) ?? empty) }
}

type EvidenceView = Pick<View, 'id' | 'step' | 'turn' | 'reference'>

export function Evidence({ sessionId, view, source, language }: {
  sessionId: string; view: EvidenceView; source: ReturnType<typeof createSourceApi>; language: Language
}) {
  const [open, setOpen] = useState(false)
  const [quote, setQuote] = useState('')
  const t = (key: CopyKey) => copy(language, key)
  const ref = view.reference
  useEffect(() => {
    if (!open || !ref) return
    const controller = new AbortController()
    setQuote('')
    void source(sessionId, view.id, AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]))
      .then(value => { if (!controller.signal.aborted) setQuote(value || copy(language, 'sourceMissing')) })
      .catch(() => { if (!controller.signal.aborted) setQuote(copy(language, 'sourceError')) })
    return () => controller.abort()
  }, [open, sessionId, view.id, !!ref, source, language])
  if (!view.step) return null
  const location = (turn?: number, step?: number) => [turn !== undefined && t('turn') + ' ' + turn, step && t('step') + ' ' + step].filter(Boolean).join(' · ')
  return <div className="dshysk-source">
    {ref ? <button type="button" aria-expanded={open} onClick={() => { setQuote(''); setOpen(!open) }}>
      {[t('source'), ref.tool ?? t(ref.role), location(ref.turn, ref.step)].filter(Boolean).join(' · ')} {open ? '⌃' : '⌄'}
    </button> : <span>{t('observed')} · {location(view.turn, view.step)} · {t('noQuote')}</span>}
    {open && <div className="dshysk-quote" role="status">
      <p>{quote || t('loading')}</p><small>{t('observed')} · {location(view.turn, view.step)}</small>
    </div>}
  </div>
}

export function Explanation({ text, className = 'dshysk-explanation' }: { text: string; className?: string }) {
  const blocks = parseExplanation(text)
  if (!blocks.length) return null
  return <div className={className}>{blocks.map((block, index) =>
    <section key={index}>
      {block.title && <h4>{block.title}</h4>}
      {block.lead && <p>{block.lead}</p>}
      {block.sketch.length > 0 && <pre>{block.sketch.join('\n')}</pre>}
      {block.caption && <p>{block.caption}</p>}
    </section>)}</div>
}

function HistoryItem({ item, sessionId, source, language }: {
  item: HistoryEntry; sessionId: string; source: ReturnType<typeof createSourceApi>; language: Language
}) {
  const t = (key: CopyKey) => copy(language, key)
  const label = t(item.tag === 'Heads up' ? 'heads' : 'know')
  const hasExplanation = !!item.explanation && parseExplanation(item.explanation).length > 0
  return <li>
    <details className="dshysk-history-item">
      <summary>
        <span className="dshysk-history-line">{item.line}</span>
        <span className="dshysk-history-tag">{label}</span>
      </summary>
      <div className="dshysk-history-detail">
        <p className="dshysk-history-full">{item.line}</p>
        <div className="dshysk-history-meta">
          <span>{label}</span>
          {item.turn !== undefined && <span>{t('turn')} {item.turn}{item.step !== undefined && ` · ${t('step')} ${item.step}`}</span>}
          <span>{new Date(item.shownAt).toLocaleString(language)}</span>
        </div>
        {hasExplanation ? <Explanation text={item.explanation ?? ''} /> : <p className="dshysk-history-empty">{t('historyNoExplanation')}</p>}
        <Evidence sessionId={sessionId} view={item} source={source} language={language} />
      </div>
    </details>
  </li>
}

function History({ sessionId, count, view, language, request, source }: {
  sessionId: string; count: number; view?: View; language: Language; request: HistoryApi; source: ReturnType<typeof createSourceApi>
}) {
  const t = (key: CopyKey) => copy(language, key)
  const [open, setOpen] = useState(false)
  const [entries, setEntries] = useState<HistoryEntry[]>()
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  // 当前提醒的内容变化时刷新已打开的列表；列表折叠时不发请求。
  const marker = view ? [view.id, view.kind, view.language ?? '', view.explanation?.length ?? 0, view.style ?? '', view.styleFailed ? 1 : 0].join(':') : ''
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoading(true)
    setFailed(false)
    void request(sessionId, AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]))
      .then(list => {
        if (controller.signal.aborted) return
        setEntries(list)
        setLoading(false)
      }, () => {
        if (controller.signal.aborted) return
        setFailed(true)
        setLoading(false)
      })
    return () => controller.abort()
  }, [open, sessionId, count, marker, retry, request])
  return <details className="dshysk-history" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <strong>{t('history')} · {count.toLocaleString(language)}</strong>
      <span>{t('historyHelp')}</span>
    </summary>
    <div className="dshysk-history-body">
      {failed && <div className="dshysk-history-state" role="status"><span>{t('historyError')}</span>
        <button type="button" onClick={() => setRetry(value => value + 1)}>{t('retry')}</button></div>}
      {!failed && loading && !entries && <p className="dshysk-history-state" role="status">{t('historyLoading')}</p>}
      {!failed && entries && !entries.length && <p className="dshysk-history-state" role="status">{t('historyEmpty')}</p>}
      {!failed && !!entries?.length && <ol className="dshysk-history-list">
        {entries.map(item => <HistoryItem key={item.id} item={item} sessionId={sessionId} source={source} language={language} />)}
      </ol>}
    </div>
  </details>
}

export function Panel({ state, busy, language, close, control, saved, message, offline, sessionId, history, source }: {
  state?: ResponseState; busy: boolean; language: Language; close: () => void; offline: boolean
  control: (command: Control) => void; saved: (action: 'restore' | 'remove', id: string) => void; message: string
  sessionId: string; history: HistoryApi; source: ReturnType<typeof createSourceApi>
}) {
  const t = (key: CopyKey) => copy(language, key)
  const status = state?.status
  const usage = status?.usage
  const number = (value: number) => value.toLocaleString(language)
  const count = (used: number, limit?: number) => limit === undefined
    ? number(used) : `${number(used)} / ${limit === 0 ? t('unlimited') : number(limit)}`
  const restoreBlocked = !!state?.view || status?.reason === 'checking'
  return <aside aria-label={t('panel')} className="dshysk-card dshysk-panel" onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); close() }
  }}>
    <div className="dshysk-header">
      <strong>FYI · {t('panel')}</strong>
      <button type="button" className="dshysk-collapse" autoFocus aria-label={t('closePanel')} onClick={close}>×</button>
    </div>
    <div className="dshysk-content">
      {offline ? <p role="status">{t('connectionError')}</p> : !status || !usage ? <p role="status">{t('loading')}</p> : <>
        <div className="dshysk-metric">
          <span className="dshysk-reason" role="status">{t(reasons[status.reason])}{status.reason === 'backoff' && ' · ' + status.skip}</span>
          {status.turn !== undefined && <span>{t('turn')} {status.turn} · {t('step')} {status.step}</span>}
        </div>
        <div className="dshysk-actions">
          <button type="button" className="dshysk-primary" disabled={busy || !status.canManual} onClick={() => control('manual')}>{t('manual')}</button>
          {status.paused || status.muted
            ? <button type="button" onClick={() => control('resume')} disabled={busy}>{t('resume')}</button>
            : <button type="button" onClick={() => control('pause')} disabled={busy || status.turn === undefined}>{t('pause')}</button>}
          {!status.muted && <button type="button" onClick={() => control('mute')} disabled={busy}>{t('mute')}</button>}
        </div>
        {message && <p className="dshysk-status" role="status">{message}</p>}
        <div className="dshysk-metrics">
          {status.next !== undefined && <div className="dshysk-metric"><span>{t('nextStep')}</span><span>{t('step')} {number(status.next)}</span></div>}
          {usage.lastAt !== undefined && <div className="dshysk-metric"><span>{t('lastAt')}</span><span>
            {new Date(usage.lastAt).toLocaleTimeString(language)}{usage.result && ' · ' + t(results[usage.result])}
          </span></div>}
          <div className="dshysk-metric"><span>{t('totalChecks')}</span><span>{count(status.checks, status.maxChecksPerTurn)} · {t('manualChecks')} {status.manual}</span></div>
          {status.reminders !== undefined && <div className="dshysk-metric"><span>{t('totalReminders')}</span><span>{count(status.reminders, status.maxRemindersPerTurn)}</span></div>}
          <div className="dshysk-metric"><span>{t('calls')}</span><span>{usage.generations} · {t('explanations')} {usage.explanations}</span></div>
          <div className="dshysk-metric"><span>Token</span><span>{!usage.generations ? t('noUsage') : !usage.reported ? t('unknownUsage')
            : [t('tokensIn') + ' ' + number(usage.input), t('tokensOut') + ' ' + number(usage.output),
              usage.reported < usage.generations && t('partial')].filter(Boolean).join(' · ')}</span></div>
        </div>
        <History sessionId={sessionId} count={state?.historyCount ?? 0} view={state?.view} language={language}
          request={history} source={source} />
        <div className="dshysk-metric"><strong>{t('later')} · {state?.later?.length ?? 0}</strong><span>{t('laterHelp')}</span></div>
        {!!state?.later?.length && restoreBlocked && <p className="dshysk-status">{t('restoreHint')}</p>}
        {state?.later?.map(item => <div className="dshysk-later" key={item.id}>
          <p>{item.line}</p>
          <div>
            <button type="button" disabled={busy || restoreBlocked} onClick={() => saved('restore', item.id)}>{t('restore')}</button>
            <button type="button" disabled={busy} onClick={() => saved('remove', item.id)}>{t('remove')}</button>
          </div>
        </div>)}
      </>}
    </div>
  </aside>
}

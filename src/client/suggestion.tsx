import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { Language } from '../core/config.js'
import type { SuggestionApi } from './api.js'
import { copy } from './i18n.js'
import { canOfferSuggestion } from './suggestion-logic.js'

export interface InputSuggestionProps extends PropsRuntime<'conversation.input.overlay'> {
  enabled: boolean
  language: Language
  request: SuggestionApi
}

interface Box { top: number; left: number; width: number; height: number }

const FALLBACK_LINE_HEIGHT = 24
const SCREEN_READER_ONLY = {
  position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden',
  clipPath: 'inset(50%)', whiteSpace: 'nowrap', border: 0,
} as const

function sameBox(left: Box | null, right: Box | null): boolean {
  return left === right || (left !== null && right !== null
    && left.top === right.top && left.left === right.left
    && left.width === right.width && left.height === right.height)
}

function editorOf(card: Element): Element | null {
  return card.querySelector('[data-composer-input]') ?? card.querySelector('[contenteditable="true"]')
}

/**
 * 输入框内的下一条指令建议。只占用 conversation.input.overlay，不修改 composer 的编辑文档；
 * Tab 通过 InputActions.insertText 写入普通草稿，绝不调用 submit。
 */
export function InputSuggestion({ sessionId, useSession, useInput, inputActions, enabled, language, request }: InputSuggestionProps) {
  const running = useSession(snapshot => snapshot.running)
  const subagent = useSession(snapshot => snapshot.subagent !== null)
  const removed = useSession(snapshot => snapshot.removed)
  const draft = useInput(input => input.draft)
  const attachmentCount = useInput(input => input.attachmentIds.length)
  const phase = useInput(input => input.phase)
  const queueLength = useInput(input => input.queue.length)
  const [composing, setComposing] = useState(false)
  const [suggestion, setSuggestion] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [visibleTick, setVisibleTick] = useState(0)
  const [box, setBox] = useState<Box | null>(null)

  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const attemptRef = useRef(0)
  const handledRef = useRef(0)
  const sessionRef = useRef(sessionId)
  const runningRef = useRef(running)
  const composingRef = useRef(false)
  const suggestionRef = useRef('')
  suggestionRef.current = suggestion

  const eligible = canOfferSuggestion({
    enabled, running, subagent, removed, draft,
    attachments: attachmentCount, phase, queued: queueLength, composing,
  })
  const latest = useRef({ enabled, eligible, language, sessionId })
  latest.current = { enabled, eligible, language, sessionId }
  const visible = suggestion !== '' && eligible && enabled

  const stop = () => {
    controllerRef.current?.abort()
    controllerRef.current = null
  }

  useEffect(() => {
    sessionRef.current = sessionId
    runningRef.current = running
    attemptRef.current = 0
    handledRef.current = 0
    stop()
    setAttempt(0)
    setSuggestion('')
    setComposing(false)
    composingRef.current = false
    return () => { stop() }
    // running is deliberately read on the switch render only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  // 观察到一次回答结束（running true -> false），且此刻输入框空闲时，才为这条回答发起预测。
  useEffect(() => {
    const was = runningRef.current
    runningRef.current = running
    if (running) {
      stop()
      setSuggestion('')
      handledRef.current = 0
      return
    }
    if (was && !running && latest.current.enabled && latest.current.eligible) {
      stop()
      setSuggestion('')
      handledRef.current = 0
      const next = attemptRef.current + 1
      attemptRef.current = next
      setAttempt(next)
    }
  }, [running, sessionId])

  // 输入框不再空闲、或功能关闭时，立刻放弃建议与在途请求。
  useEffect(() => {
    if (!eligible || !enabled) {
      stop()
      setSuggestion('')
    }
  }, [eligible, enabled])

  useEffect(() => {
    if (attempt === 0 || handledRef.current === attempt) return
    if (document.visibilityState !== 'visible') return
    handledRef.current = attempt
    const current = latest.current
    if (!current.enabled || !current.eligible) return
    const controller = new AbortController()
    controllerRef.current?.abort()
    controllerRef.current = controller
    const expectedAttempt = attempt
    const expectedSession = current.sessionId
    void request(expectedSession, current.language, controller.signal)
      .then(text => {
        if (controller.signal.aborted || controllerRef.current !== controller) return
        if (attemptRef.current !== expectedAttempt || sessionRef.current !== expectedSession) return
        if (text) setSuggestion(text)
      })
      .catch(() => {})
      .finally(() => { if (controllerRef.current === controller) controllerRef.current = null })
  }, [attempt, visibleTick, request])

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') setVisibleTick(value => value + 1)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  useEffect(() => {
    const editorAt = (target: EventTarget | null): Element | null => {
      const anchor = anchorRef.current
      const card = anchor?.closest('[data-composer-card]')
      if (!card || !(target instanceof Node)) return null
      const editor = editorOf(card)
      if (!editor || !(target === editor || editor.contains(target))) return null
      return editor
    }
    const onCompositionStart = (event: Event) => {
      if (!editorAt(event.target)) return
      composingRef.current = true
      setComposing(true)
      stop()
      setSuggestion('')
    }
    const onCompositionEnd = (event: Event) => {
      if (!editorAt(event.target)) return
      composingRef.current = false
      setComposing(false)
    }
    const onEdit = (event: Event) => {
      if (!editorAt(event.target)) return
      stop()
      setSuggestion('')
    }
    document.addEventListener('compositionstart', onCompositionStart, true)
    document.addEventListener('compositionend', onCompositionEnd, true)
    for (const type of ['beforeinput', 'input', 'paste', 'drop']) document.addEventListener(type, onEdit, true)
    return () => {
      document.removeEventListener('compositionstart', onCompositionStart, true)
      document.removeEventListener('compositionend', onCompositionEnd, true)
      for (const type of ['beforeinput', 'input', 'paste', 'drop']) document.removeEventListener(type, onEdit, true)
    }
  }, [])

  // 只有建议可见且焦点位于输入框编辑器内才拦截 Tab/Escape；其余场景保留原生键盘行为。
  useEffect(() => {
    if (suggestion === '') return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.isComposing || event.keyCode === 229 || composingRef.current) return
      const anchor = anchorRef.current
      const card = anchor?.closest('[data-composer-card]')
      if (!card) return
      const editor = editorOf(card)
      if (!editor) return
      const active = document.activeElement
      if (active === null || !(active === editor || editor.contains(active))) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        stop()
        setSuggestion('')
        return
      }
      if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
      if (!latest.current.enabled || !latest.current.eligible) return
      const value = suggestionRef.current
      if (value === '') return
      let inserted = false
      try {
        inserted = inputActions.insertText(value, inputActions.captureInsertion()) === true
      } catch {
        inserted = false
      }
      if (!inserted) return
      event.preventDefault()
      event.stopPropagation()
      stop()
      setSuggestion('')
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [suggestion, inputActions])

  useLayoutEffect(() => {
    if (!visible) {
      setBox(previous => previous === null ? previous : null)
      return undefined
    }
    const measure = () => {
      const anchor = anchorRef.current
      const card = anchor?.closest('[data-composer-card]')
      const editor = card ? editorOf(card) : null
      if (!card || !editor) {
        setBox(previous => previous === null ? previous : null)
        return
      }
      const cardRect = card.getBoundingClientRect()
      const editorRect = editor.getBoundingClientRect()
      if (editorRect.width <= 0 || editorRect.height <= 0) {
        setBox(previous => previous === null ? previous : null)
        return
      }
      const computed = getComputedStyle(editor)
      const number = (value: string, fallback: number) => {
        const parsed = Number.parseFloat(value)
        return Number.isFinite(parsed) ? parsed : fallback
      }
      const paddingTop = number(computed.paddingTop, 4)
      const paddingLeft = number(computed.paddingLeft, 14)
      const paddingRight = number(computed.paddingRight, 8)
      const lineHeight = number(computed.lineHeight, FALLBACK_LINE_HEIGHT)
      const width = Math.max(0, editorRect.width - paddingLeft - paddingRight - 2)
      if (width < 48) {
        setBox(previous => previous === null ? previous : null)
        return
      }
      const next: Box = {
        top: Math.max(0, Math.round(editorRect.top - cardRect.top + paddingTop)),
        left: Math.max(0, Math.round(editorRect.left - cardRect.left + paddingLeft)),
        width: Math.round(width),
        height: Math.round(lineHeight > 0 ? lineHeight : FALLBACK_LINE_HEIGHT),
      }
      setBox(previous => sameBox(previous, next) ? previous : next)
    }
    measure()
    const anchor = anchorRef.current
    const card = anchor?.closest('[data-composer-card]')
    const editor = card ? editorOf(card) : null
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(measure)
      if (card) observer.observe(card)
      if (editor) observer.observe(editor)
    }
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [visible, suggestion, sessionId, language])

  const announce = language === 'zh-CN'
    ? `${copy(language, 'suggestionLabel')}：${suggestion}。${copy(language, 'suggestionReady')}`
    : `${copy(language, 'suggestionLabel')}: ${suggestion}. ${copy(language, 'suggestionReady')}`

  return <>
    {visible && <span role="status" aria-live="polite" aria-atomic="true" style={SCREEN_READER_ONLY}>{announce}</span>}
    <span ref={anchorRef} data-dsh-fyi-suggestion-anchor="" aria-hidden="true" style={{ display: 'none' }} />
    {visible && box !== null && <div
      data-dsh-fyi-suggestion="true"
      aria-hidden="true"
      title={suggestion}
      style={{
        position: 'absolute', zIndex: 3, display: 'flex', alignItems: 'center', gap: 8,
        boxSizing: 'border-box', top: box.top, left: box.left, width: box.width, height: box.height,
        fontFamily: 'inherit', fontSize: 'inherit', lineHeight: 'inherit',
        color: 'var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary, currentColor))',
        background: 'transparent', opacity: 0.92, pointerEvents: 'none', userSelect: 'none',
        whiteSpace: 'nowrap', overflow: 'hidden',
      }}
    >
      <span style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{suggestion}</span>
      <kbd
        title={copy(language, 'suggestionAccept')}
        style={{
          flex: 'none', fontFamily: 'inherit', fontSize: 11, lineHeight: '16px', padding: '0 5px', borderRadius: 4,
          border: '1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 20%, transparent))',
          color: 'var(--dsw-alias-label-tertiary, inherit)', background: 'transparent',
        }}
      >Tab</kbd>
    </div>}
  </>
}

import { useEffect, useRef, useState } from 'react'

export function useCardSelection(scope) {
  const [active, setActive] = useState(false)
  const [chosen, setChosen] = useState(new Map())
  const gesture = useRef(null)
  const consumed = useRef(null)
  const stop = () => { if (gesture.current) clearTimeout(gesture.current.timer); gesture.current = null }
  const clear = () => { stop(); consumed.current = null; setChosen(new Map()); setActive(false) }
  useEffect(() => { clear(); return stop }, [scope])
  useEffect(() => {
    // Selection can move the layout under the finger. Consume the release click
    // at document capture, even when it lands on a newly displayed action.
    // A fresh pointer down is a new intentional gesture and may use any action.
    const begin = () => { consumed.current = null }
    const releaseClick = event => {
      if (consumed.current == null) return
      consumed.current = null
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    document.addEventListener('pointerdown', begin, true)
    document.addEventListener('keydown', begin, true)
    document.addEventListener('click', releaseClick, true)
    return () => { document.removeEventListener('pointerdown', begin, true); document.removeEventListener('keydown', begin, true); document.removeEventListener('click', releaseClick, true) }
  }, [])
  useEffect(() => {
    if (!active) return undefined
    const escape = event => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[role="dialog"][aria-modal="true"]')) clear() }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [active])
  const toggle = (key, item) => {
    setActive(true)
    setChosen(previous => { const next = new Map(previous); if (next.has(key)) next.delete(key); else next.set(key, item); return next })
  }
  return {
    active, start: () => setActive(true), clear, count: chosen.size, items: [...chosen.values()], has: key => chosen.has(key), toggle,
    visibleSelected: rows => rows.length > 0 && rows.every(([key]) => chosen.has(key)),
    selectVisible: rows => {
      setActive(true)
      setChosen(previous => { const next = new Map(previous); const all = rows.every(([key]) => next.has(key)); for (const [key, item] of rows) { if (all) next.delete(key); else next.set(key, item) } return next })
    },
    bind: (key, item, enabled = true) => enabled ? {
      onPointerDown: event => {
        if (active && event.target.closest('input,select,textarea,.quantity-input')) { event.preventDefault(); return }
        if (event.button !== 0 || event.isPrimary === false || event.target.closest('input,select,textarea,.quantity-input,[data-selection-exclude]')) return
        stop(); consumed.current = null
        const x = event.clientX, y = event.clientY
        const timer = setTimeout(() => {
          consumed.current = key
          setActive(true)
          setChosen(previous => new Map(previous).set(key, item))
        }, 500)
        gesture.current = { timer, x, y }
      },
      onPointerMove: event => { const value = gesture.current; if (value && Math.hypot(event.clientX - value.x, event.clientY - value.y) > 10) stop() },
      onPointerUp: stop, onPointerCancel: stop, onPointerLeave: stop,
      onContextMenu: event => { if (gesture.current || active || consumed.current === key) event.preventDefault() },
      onClickCapture: event => {
        if (consumed.current === key) { consumed.current = null; event.preventDefault(); event.stopPropagation(); return }
        if (active) { event.preventDefault(); event.stopPropagation(); toggle(key, item) }
      },
      'data-selected': chosen.has(key) ? 'true' : undefined,
    } : {},
  }
}

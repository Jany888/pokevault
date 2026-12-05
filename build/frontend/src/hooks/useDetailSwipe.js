import { useEffect, useRef } from 'react'

export function detailSwipeDirection({ dx, dy, elapsed, multiple = false }) {
  if (multiple || elapsed > 1200 || Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.5) return null
  return dx < 0 ? 'next' : 'previous'
}

/** Horizontal touch navigation leaves vertical scrolling and form controls alone. */
export function useDetailSwipe(navigation, enabled = true) {
  const gesture = useRef(null)
  const pointers = useRef(new Set())
  const consumed = useRef(false)
  const current = useRef({ navigation, enabled })
  current.current = { navigation, enabled }
  useEffect(() => {
    const begin = () => { consumed.current = false }
    const click = event => {
      if (!consumed.current) return
      consumed.current = false
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    document.addEventListener('pointerdown', begin, true)
    document.addEventListener('keydown', begin, true)
    document.addEventListener('click', click, true)
    return () => { document.removeEventListener('pointerdown', begin, true); document.removeEventListener('keydown', begin, true); document.removeEventListener('click', click, true) }
  }, [])
  return {
    style: { touchAction: 'pan-y pinch-zoom' },
    onPointerDown: event => {
      if (!enabled || !navigation || navigation.busy || event.pointerType !== 'touch') return
      pointers.current.add(event.pointerId)
      if (pointers.current.size > 1) { gesture.current = null; return }
      const control = event.target.closest('input,select,textarea,button,a,[contenteditable="true"],[data-swipe-ignore]')
      if (control && !event.target.closest('[data-card-swipe-surface]')) return
      gesture.current = { x: event.clientX, y: event.clientY, time: performance.now(), id: event.pointerId }
    },
    onPointerMove: event => {
      const start = gesture.current
      if (!start || pointers.current.size !== 1 || event.pointerId !== start.id) return
      const dx = event.clientX - start.x, dy = event.clientY - start.y
      if (Math.abs(dx) >= 24 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        event.currentTarget.setPointerCapture?.(event.pointerId)
        consumed.current = true
      }
    },
    onPointerUp: event => {
      pointers.current.delete(event.pointerId)
      const start = gesture.current
      gesture.current = null
      if (!start || start.id !== event.pointerId || !current.current.enabled) return
      const direction = detailSwipeDirection({ dx: event.clientX - start.x, dy: event.clientY - start.y, elapsed: performance.now() - start.time })
      const action = direction && current.current.navigation?.[direction]
      if (action && !current.current.navigation?.busy) { consumed.current = true; action() }
    },
    onPointerCancel: event => { pointers.current.delete(event.pointerId); gesture.current = null },
  }
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

const TRACK_PADDING_PX = 4
const MIN_THUMB_HEIGHT_PX = 36
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

/**
 * Pure geometry helper for custom dropdown scrollbar thumb sizing & position.
 */
export function computeDropdownScrollbarMetrics({ scrollHeight, clientHeight, scrollTop, trackHeight }) {
  const maxScroll = Math.max(0, scrollHeight - clientHeight)
  const usableTrack = Math.max(0, trackHeight - TRACK_PADDING_PX * 2)
  if (maxScroll <= 2 || usableTrack <= 0 || scrollHeight <= 0) {
    return { scrollable: false, thumbHeight: 0, thumbTop: TRACK_PADDING_PX, maxScroll: 0, travel: 0 }
  }
  const rawThumb = Math.round((clientHeight / scrollHeight) * usableTrack)
  const thumbHeight = Math.min(usableTrack, Math.max(MIN_THUMB_HEIGHT_PX, rawThumb))
  const travel = Math.max(1, usableTrack - thumbHeight)
  const ratio = Math.max(0, Math.min(1, scrollTop / maxScroll))
  const thumbTop = TRACK_PADDING_PX + Math.round(ratio * travel)
  return { scrollable: true, thumbHeight, thumbTop, maxScroll, travel }
}

/**
 * Scrollable dropdown list with a wide, high-contrast, pointer-captured slider rail.
 *
 * Unlike tiny native thin/overlay scrollbars (which sit on top of option buttons or
 * blur search inputs on click), this dedicated 16px rail:
 * - Never overlaps option buttons
 * - Never blurs the dropdown search input or triggers outside-click dismissal
 * - Keeps dragging smoothly even if the pointer drifts outside the dropdown
 * - Stays 100% synced with mouse wheel, touch swipe, and keyboard scrolling
 */
export default function ScrollableDropdownList({
  id,
  role = 'listbox',
  ariaLabel,
  className = '',
  listClassName = 'max-h-64',
  listRef = null,
  children,
}) {
  const scrollRef = useRef(null)
  const assignScrollRef = useCallback(node => {
    scrollRef.current = node
    if (typeof listRef === 'function') listRef(node)
    else if (listRef && typeof listRef === 'object') listRef.current = node
  }, [listRef])
  const trackRef = useRef(null)
  const dragRef = useRef(null)
  const [dragging, setDragging] = useState(false)
  const [metrics, setMetrics] = useState({
    scrollable: false,
    thumbHeight: 0,
    thumbTop: TRACK_PADDING_PX,
    maxScroll: 0,
    travel: 0,
  })

  const syncMetrics = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const trackHeight = trackRef.current?.clientHeight || el.clientHeight
    const next = computeDropdownScrollbarMetrics({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollTop: el.scrollTop,
      trackHeight,
    })
    setMetrics(prev => (
      prev.scrollable === next.scrollable
      && prev.thumbHeight === next.thumbHeight
      && prev.thumbTop === next.thumbTop
      && prev.maxScroll === next.maxScroll
        ? prev
        : next
    ))
  }, [])

  useIsomorphicLayoutEffect(() => {
    syncMetrics()
  })

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return undefined
    syncMetrics()
    let ro
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncMetrics)
      ro.observe(el)
    }
    let mo
    if (typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(syncMetrics)
      mo.observe(el, { childList: true, subtree: true })
    }
    return () => {
      ro?.disconnect()
      mo?.disconnect()
    }
  }, [syncMetrics])

  const handleTrackPointerDown = event => {
    const el = scrollRef.current
    const track = trackRef.current
    if (!el || !track || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()

    const current = computeDropdownScrollbarMetrics({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollTop: el.scrollTop,
      trackHeight: track.clientHeight,
    })
    if (!current.scrollable) return

    const rect = track.getBoundingClientRect()
    const clickY = event.clientY - rect.top
    const onThumb = clickY >= current.thumbTop && clickY <= current.thumbTop + current.thumbHeight

    let startScrollTop = el.scrollTop
    if (!onThumb) {
      const targetThumbTop = Math.max(
        TRACK_PADDING_PX,
        Math.min(TRACK_PADDING_PX + current.travel, clickY - current.thumbHeight / 2),
      )
      const fraction = (targetThumbTop - TRACK_PADDING_PX) / Math.max(1, current.travel)
      startScrollTop = fraction * current.maxScroll
      el.scrollTop = startScrollTop
      syncMetrics()
    }

    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startScrollTop,
      maxScroll: current.maxScroll,
      travel: current.travel,
    }
    setDragging(true)
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId)
    } catch {
      /* ignore synthetic pointer events */
    }
  }

  const handleTrackPointerMove = event => {
    const drag = dragRef.current
    const el = scrollRef.current
    if (!drag || !el) return
    event.preventDefault()
    event.stopPropagation()
    const deltaY = event.clientY - drag.startY
    const nextScroll = drag.startScrollTop + (deltaY / Math.max(1, drag.travel)) * drag.maxScroll
    el.scrollTop = Math.max(0, Math.min(drag.maxScroll, nextScroll))
    syncMetrics()
  }

  const handleTrackPointerUp = event => {
    if (!dragRef.current) return
    event.preventDefault()
    event.stopPropagation()
    const pointerId = dragRef.current.pointerId
    dragRef.current = null
    setDragging(false)
    try {
      if (event.currentTarget.hasPointerCapture?.(pointerId)) {
        event.currentTarget.releasePointerCapture(pointerId)
      }
    } catch {
      /* ignore */
    }
  }

  return (
    <div className={`relative flex min-w-0 items-stretch ${className}`}>
      <div
        ref={assignScrollRef}
        id={id}
        role={role}
        aria-label={ariaLabel}
        onScroll={syncMetrics}
        className={`no-scrollbar min-w-0 flex-1 overflow-y-auto overscroll-contain ${listClassName}`}
      >
        {children}
      </div>
      {metrics.scrollable && (
        <div
          ref={trackRef}
          data-dropdown-scrollbar="true"
          aria-hidden="true"
          onMouseDown={event => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onClick={event => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onPointerDown={handleTrackPointerDown}
          onPointerMove={handleTrackPointerMove}
          onPointerUp={handleTrackPointerUp}
          onPointerCancel={handleTrackPointerUp}
          className={`relative ml-2 w-4 shrink-0 select-none rounded-full border border-border/80 bg-bg-elevated/90 touch-none ${
            dragging ? 'cursor-grabbing border-brand-red/60' : 'cursor-pointer hover:border-text-muted/60'
          }`}
        >
          <div
            data-dropdown-scrollbar-thumb="true"
            className={`absolute left-[3px] right-[3px] rounded-full transition-colors ${
              dragging ? 'bg-brand-red shadow-sm' : 'bg-text-secondary/65 hover:bg-brand-red/90'
            }`}
            style={{
              top: `${metrics.thumbTop}px`,
              height: `${metrics.thumbHeight}px`,
            }}
          />
        </div>
      )}
    </div>
  )
}

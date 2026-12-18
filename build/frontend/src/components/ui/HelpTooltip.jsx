import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const TONE_CLASSES = {
  default: 'border-border text-text-muted hover:text-text-primary',
  availability: 'border-yellow/40 bg-yellow/10 text-yellow hover:bg-yellow/20',
  shop: 'border-green/40 bg-green/10 text-green hover:bg-green/20',
}

export default function HelpTooltip({ label, children, symbol = '?', tone = 'default', interactive = false }) {
  const anchor = useRef(null)
  const tooltip = useRef(null)
  const focusFrame = useRef(null)
  const closeTimer = useRef(null)
  const id = useId()
  const [position, setPosition] = useState(null)
  const [pinned, setPinned] = useState(false)

  const clearCloseTimer = () => {
    if (closeTimer.current != null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  const open = () => {
    clearCloseTimer()
    if (!anchor.current) return
    const box = anchor.current.getBoundingClientRect()
    const width = Math.min(interactive ? 300 : 260, window.innerWidth - 24)
    const above = box.top > window.innerHeight - 210
    setPosition({
      left: Math.max(12, Math.min(box.left - width / 2, window.innerWidth - width - 12)),
      top: above ? box.top - 8 : box.bottom + 8,
      width,
      transform: above ? 'translateY(-100%)' : undefined,
    })
  }

  const closeNow = () => {
    clearCloseTimer()
    setPinned(false)
    setPosition(null)
  }

  const scheduleClose = () => {
    if (pinned) return
    clearCloseTimer()
    if (interactive) {
      closeTimer.current = setTimeout(() => {
        if (document.activeElement !== anchor.current && !tooltip.current?.contains(document.activeElement)) {
          setPosition(null)
        }
      }, 150)
    } else if (document.activeElement !== anchor.current) {
      setPosition(null)
    }
  }

  const cancelOpen = () => {
    if (focusFrame.current != null) cancelAnimationFrame(focusFrame.current)
    focusFrame.current = null
  }

  const openAfterFocus = () => {
    cancelOpen()
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = requestAnimationFrame(() => {
        focusFrame.current = null
        if (document.activeElement === anchor.current) open()
      })
    })
  }

  useEffect(() => () => {
    cancelOpen()
    clearCloseTimer()
  }, [])

  useEffect(() => {
    if (!position) return undefined
    const close = event => {
      if (event.type === 'scroll' && tooltip.current?.contains(event.target)) {
        return
      }
      if (
        event.type !== 'pointerdown'
        || (
          !anchor.current?.contains(event.target)
          && !tooltip.current?.contains(event.target)
          && !event.target?.closest?.('[data-condition-scale-tooltip]')
        )
      ) {
        closeNow()
      }
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [position])

  const toneClass = TONE_CLASSES[tone] || TONE_CLASSES.default

  return <>
    <button
      ref={anchor}
      type="button"
      aria-label={`${label} help`}
      aria-describedby={position && !interactive ? id : undefined}
      aria-controls={position && interactive ? id : undefined}
      aria-expanded={Boolean(position)}
      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-bold transition-colors focus-visible:ring-2 focus-visible:ring-brand-red ${toneClass}`}
      onMouseEnter={open}
      onMouseLeave={scheduleClose}
      onFocus={openAfterFocus}
      onBlur={() => {
        cancelOpen()
        if (!interactive) closeNow()
        else scheduleClose()
      }}
      onClick={event => {
        event.stopPropagation()
        if (interactive) {
          if (pinned && position) {
            closeNow()
          } else {
            setPinned(true)
            open()
          }
        } else {
          openAfterFocus()
        }
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          cancelOpen()
          closeNow()
        }
      }}
    >{symbol}</button>
    {position && createPortal(
      <div
        ref={tooltip}
        id={id}
        role={interactive ? 'dialog' : 'tooltip'}
        aria-label={interactive ? label : undefined}
        className="fixed z-[100] rounded-xl border border-border bg-bg-elevated p-3 text-xs leading-relaxed text-text-primary shadow-xl"
        style={position}
        onMouseEnter={interactive ? clearCloseTimer : undefined}
        onMouseLeave={interactive ? scheduleClose : undefined}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            closeNow()
            anchor.current?.focus()
          }
        }}
      >{children}</div>,
      document.body,
    )}
  </>
}

import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export default function HelpTooltip({ label, children, symbol = '?', tone = 'default' }) {
  const anchor = useRef(null)
  const tooltip = useRef(null)
  const focusFrame = useRef(null)
  const id = useId()
  const [position, setPosition] = useState(null)
  const open = () => {
    const box = anchor.current.getBoundingClientRect()
    const width = Math.min(260, window.innerWidth - 24)
    const above = box.top > window.innerHeight - 180
    setPosition({ left: Math.max(12, Math.min(box.left - width / 2, window.innerWidth - width - 12)), top: above ? box.top - 8 : box.bottom + 8, width, transform: above ? 'translateY(-100%)' : undefined })
  }
  const cancelOpen = () => { if (focusFrame.current != null) cancelAnimationFrame(focusFrame.current); focusFrame.current = null }
  const openAfterFocus = () => {
    cancelOpen()
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = requestAnimationFrame(() => { focusFrame.current = null; if (document.activeElement === anchor.current) open() })
    })
  }
  useEffect(() => () => { if (focusFrame.current != null) cancelAnimationFrame(focusFrame.current) }, [])
  useEffect(() => {
    if (!position) return undefined
    const close = event => {
      if (event.type !== 'pointerdown' || !anchor.current?.contains(event.target) && !tooltip.current?.contains(event.target)) setPosition(null)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close) }
  }, [position])
  return <>
    <button ref={anchor} type="button" aria-label={`${label} help`} aria-describedby={position ? id : undefined} aria-expanded={Boolean(position)}
      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-bold focus-visible:ring-2 focus-visible:ring-brand-red ${tone === 'availability' ? 'border-yellow/40 bg-yellow/10 text-yellow' : 'border-border text-text-muted hover:text-text-primary'}`}
      onMouseEnter={open} onMouseLeave={() => { if (document.activeElement !== anchor.current) setPosition(null) }} onFocus={openAfterFocus} onBlur={() => { cancelOpen(); setPosition(null) }}
      onClick={event => { event.stopPropagation(); openAfterFocus() }} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); cancelOpen(); setPosition(null) } }}>{symbol}</button>
    {position && createPortal(<div ref={tooltip} id={id} role="tooltip" className="fixed z-[100] rounded-xl border border-border bg-bg-elevated p-3 text-xs leading-relaxed text-text-primary shadow-xl" style={position}>{children}</div>, document.body)}
  </>
}

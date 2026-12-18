import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export const CONDITION_SCALE = [
  {
    code: 'MT',
    name: 'Mint',
    summary: 'Flawless, pack-fresh condition',
    badgeClass: 'border-cyan-400/50 bg-cyan-500/15 text-cyan-300',
    activeClass: 'border-cyan-400 bg-cyan-500/30 text-cyan-100 ring-1 ring-cyan-400/60',
    dotClass: 'bg-cyan-400',
  },
  {
    code: 'NM',
    name: 'Near Mint',
    summary: 'Minimal or no visible wear',
    badgeClass: 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300',
    activeClass: 'border-emerald-400 bg-emerald-500/30 text-emerald-100 ring-1 ring-emerald-400/60',
    dotClass: 'bg-emerald-400',
  },
  {
    code: 'EX',
    name: 'Excellent',
    summary: 'Minor edge or corner wear',
    badgeClass: 'border-lime-400/50 bg-lime-500/15 text-lime-300',
    activeClass: 'border-lime-400 bg-lime-500/30 text-lime-100 ring-1 ring-lime-400/60',
    dotClass: 'bg-lime-400',
  },
  {
    code: 'GD',
    name: 'Good',
    summary: 'Noticeable wear, sleeve-playable',
    badgeClass: 'border-yellow/50 bg-yellow/15 text-yellow',
    activeClass: 'border-yellow bg-yellow/30 text-text-primary ring-1 ring-yellow/60',
    dotClass: 'bg-yellow',
  },
  {
    code: 'LP',
    name: 'Light Played',
    summary: 'Moderate wear or light creases',
    badgeClass: 'border-orange-400/50 bg-orange-500/15 text-orange-300',
    activeClass: 'border-orange-400 bg-orange-500/30 text-orange-100 ring-1 ring-orange-400/60',
    dotClass: 'bg-orange-400',
  },
  {
    code: 'PL',
    name: 'Played',
    summary: 'Heavy wear or whitening',
    badgeClass: 'border-red-400/50 bg-red-500/15 text-red-300',
    activeClass: 'border-red-400 bg-red-500/30 text-red-100 ring-1 ring-red-400/60',
    dotClass: 'bg-red-400',
  },
  {
    code: 'PO',
    name: 'Poor',
    summary: 'Major damage or heavy creases',
    badgeClass: 'border-rose-500/60 bg-rose-950/60 text-rose-300',
    activeClass: 'border-rose-400 bg-rose-900/80 text-rose-100 ring-1 ring-rose-400/60',
    dotClass: 'bg-rose-500',
  },
]

export const CONDITION_MAP = Object.fromEntries(CONDITION_SCALE.map(item => [item.code, item]))

export function getConditionMeta(code) {
  const normalized = String(code || '').trim().toUpperCase()
  return CONDITION_MAP[normalized] || {
    code: normalized || '?',
    name: normalized || 'Unknown',
    summary: 'External condition code',
    badgeClass: 'border-border bg-bg-elevated text-text-secondary',
    activeClass: 'border-brand-red bg-brand-red/20 text-text-primary',
    dotClass: 'bg-text-muted',
  }
}

export default function ConditionBadge({ condition, className = '' }) {
  const anchor = useRef(null)
  const tooltip = useRef(null)
  const id = useId()
  const [position, setPosition] = useState(null)

  const open = () => {
    if (!anchor.current) return
    const box = anchor.current.getBoundingClientRect()
    const width = Math.min(264, window.innerWidth - 24)
    const above = box.top > window.innerHeight - 250
    setPosition({
      left: Math.max(12, Math.min(box.left + box.width / 2 - width / 2, window.innerWidth - width - 12)),
      top: above ? box.top - 8 : box.bottom + 8,
      width,
      transform: above ? 'translateY(-100%)' : undefined,
    })
  }

  useEffect(() => {
    if (!position) return undefined
    const close = event => {
      if (event.type !== 'pointerdown' || (!anchor.current?.contains(event.target) && !tooltip.current?.contains(event.target))) {
        setPosition(null)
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

  if (!condition) return null
  const meta = getConditionMeta(condition)

  return <>
    <button
      ref={anchor}
      type="button"
      aria-label={`Condition ${meta.code} (${meta.name}) — show condition scale`}
      aria-describedby={position ? id : undefined}
      onMouseEnter={open}
      onMouseLeave={() => { if (document.activeElement !== anchor.current) setPosition(null) }}
      onFocus={open}
      onBlur={() => setPosition(null)}
      onClick={event => {
        event.stopPropagation()
        if (position) setPosition(null)
        else open()
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          setPosition(null)
        }
      }}
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold leading-tight transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-red ${meta.badgeClass} ${className}`}
    >
      <span className={`size-1.5 rounded-full ${meta.dotClass}`} aria-hidden="true" />
      {meta.code}
    </button>
    {position && createPortal(
      <div
        ref={tooltip}
        id={id}
        role="tooltip"
        data-condition-scale-tooltip="true"
        className="fixed z-[110] rounded-xl border border-border bg-bg-elevated p-3 text-xs text-text-primary shadow-xl"
        style={position}
      >
        <p className="mb-2 text-[11px] font-bold text-text-primary">Condition scale (best → worst)</p>
        <ol className="space-y-1">
          {CONDITION_SCALE.map(tier => {
            const current = tier.code === meta.code
            return (
              <li
                key={tier.code}
                className={`flex items-center gap-2 rounded-lg px-1.5 py-1 text-[11px] ${
                  current ? 'border border-border bg-bg-card font-bold text-text-primary' : 'text-text-secondary'
                }`}
              >
                <span className={`inline-flex w-7 shrink-0 items-center justify-center rounded border px-1 py-0.5 text-[10px] font-bold ${tier.badgeClass}`}>
                  {tier.code}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block leading-tight">{tier.name}{current ? ' · Current' : ''}</span>
                  <span className="block text-[10px] font-normal text-text-muted">{tier.summary}</span>
                </span>
              </li>
            )
          })}
        </ol>
      </div>,
      document.body,
    )}
  </>
}

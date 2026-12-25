import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import CardPrice from '../CardPrice'
import SetReleaseDate from '../SetReleaseDate'
import { VARIANT_PILL_META } from '../../utils/cardVariants'
import AvailabilityHint from './AvailabilityHint'

function variantDisplayName(variant) {
  return typeof variant === 'string' ? variant : variant.name || variant.label || ''
}

function variantColor(variant) {
  const name = variantDisplayName(variant)
  const type = typeof variant === 'object' ? variant.type || variant.details?.type : ''
  if (name === 'Custom') return 'badge-yellow border-yellow/40'
  const canonical = /reverse|expansion stamp/i.test(name) || type === 'reverse' ? 'Reverse Holo'
    : /first edition|1st edition/i.test(name) ? 'First Edition'
      : /holo/i.test(name) || type === 'holo' ? 'Holo' : name
  return VARIANT_PILL_META[canonical]?.className || 'border-teal-500 bg-teal-700 text-white'
}

function VariantOverflowButton({ entries, cardName = '' }) {
  const anchor = useRef(null)
  const popover = useRef(null)
  const focusFrame = useRef(null)
  const closeTimer = useRef(null)
  const pinnedRef = useRef(false)
  const openedAtRef = useRef(0)
  const id = useId()
  const [position, setPosition] = useState(null)

  const clearCloseTimer = () => {
    if (closeTimer.current != null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  const cancelFocusOpen = () => {
    if (focusFrame.current != null) {
      cancelAnimationFrame(focusFrame.current)
      focusFrame.current = null
    }
  }

  const open = () => {
    clearCloseTimer()
    if (!anchor.current) return
    const box = anchor.current.getBoundingClientRect()
    const width = Math.min(264, window.innerWidth - 24)
    const above = box.top > window.innerHeight - 210
    openedAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now()
    setPosition({
      left: Math.max(12, Math.min(box.left + box.width / 2 - width / 2, window.innerWidth - width - 12)),
      top: above ? box.top - 8 : box.bottom + 8,
      width,
      transform: above ? 'translateY(-100%)' : undefined,
    })
  }

  const openAfterFocus = () => {
    cancelFocusOpen()
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = requestAnimationFrame(() => {
        focusFrame.current = null
        if (document.activeElement === anchor.current) open()
      })
    })
  }

  const closeNow = () => {
    cancelFocusOpen()
    clearCloseTimer()
    pinnedRef.current = false
    setPosition(null)
  }

  const scheduleClose = () => {
    if (pinnedRef.current) return
    clearCloseTimer()
    closeTimer.current = setTimeout(() => {
      if (!pinnedRef.current && document.activeElement !== anchor.current && !popover.current?.contains(document.activeElement)) {
        setPosition(null)
      }
    }, 150)
  }

  useEffect(() => () => {
    cancelFocusOpen()
    clearCloseTimer()
  }, [])

  useEffect(() => {
    if (!position) return undefined
    const close = event => {
      if (event.type === 'scroll') {
        if (popover.current?.contains(event.target)) return
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        if (now - openedAtRef.current < 180) return
      }
      if (event.type !== 'pointerdown' || (!anchor.current?.contains(event.target) && !popover.current?.contains(event.target))) {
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

  const allNames = entries.map(variantDisplayName).join(', ')
  const triggerLabel = `Show all ${entries.length} variants${cardName ? ` for ${cardName}` : ''}`

  return <>
    <button
      ref={anchor}
      type="button"
      data-selection-exclude="true"
      data-variant-overflow="true"
      aria-label={triggerLabel}
      aria-controls={position ? id : undefined}
      aria-expanded={Boolean(position)}
      title={allNames}
      className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-border bg-bg-elevated px-1.5 py-1 text-[10px] font-bold leading-tight text-text-secondary transition-colors hover:border-brand-red/60 hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-red"
      onMouseEnter={open}
      onMouseLeave={scheduleClose}
      onFocus={openAfterFocus}
      onBlur={() => {
        cancelFocusOpen()
        scheduleClose()
      }}
      onClick={event => {
        event.stopPropagation()
        cancelFocusOpen()
        if (pinnedRef.current && position) {
          closeNow()
        } else {
          pinnedRef.current = true
          open()
        }
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          closeNow()
        }
      }}
    >...</button>
    {position && createPortal(
      <div
        ref={popover}
        id={id}
        role="dialog"
        aria-label={`All variants${cardName ? ` for ${cardName}` : ''}`}
        data-variant-overflow-popover="true"
        className="fixed z-[120] rounded-xl border border-border bg-bg-elevated p-3 text-xs text-text-primary shadow-xl"
        style={position}
        onMouseEnter={clearCloseTimer}
        onMouseLeave={scheduleClose}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            closeNow()
            anchor.current?.focus()
          }
        }}
      >
        <p className="mb-2 text-[11px] font-bold text-text-primary">All variants ({entries.length})</p>
        <div className="flex flex-wrap gap-1.5">
          {entries.map((variant, index) => {
            const name = variantDisplayName(variant)
            return <Fragment key={`${name}:${index}`}>
              <span className={`inline-block whitespace-normal break-words rounded-md border px-2 py-1 text-[11px] font-bold leading-tight ${variantColor(variant)}`}>{name}</span>
              {typeof variant === 'object' && variant.is_custom && <span className="badge-yellow inline-block rounded-md border border-yellow/40 px-1.5 py-1 text-[10px] font-bold leading-tight">Custom</span>}
            </Fragment>
          })}
        </div>
      </div>,
      document.body,
    )}
  </>
}

function computeInlineVariantCount(entries, max) {
  if (entries.length <= 1 || max <= 1) return Math.min(entries.length, max)
  const first = variantDisplayName(entries[0])
  const second = variantDisplayName(entries[1])
  const hasCustomBadge = (typeof entries[0] === 'object' && entries[0].is_custom)
    || (typeof entries[1] === 'object' && entries[1].is_custom)
  if (hasCustomBadge) return 1
  if (entries.length > 2) {
    if (first.length > 14 || second.length > 14 || (first.length + second.length) > 23) return 1
    return 2
  }
  if (first.length > 20 || second.length > 20 || (first.length + second.length) > 28) return 1
  return 2
}

export function VariantTags({ variants = [], max = 2, cardName = '', className = '' }) {
  const entries = variants.filter(Boolean)
  if (!entries.length) return null
  const visibleCount = computeInlineVariantCount(entries, max)
  return <div className={`card-variant-tags flex min-h-[24px] min-w-0 flex-nowrap items-center gap-1 overflow-hidden ${className}`}>
    {entries.slice(0, visibleCount).map((variant, index) => {
      const name = variantDisplayName(variant)
      const isCustom = typeof variant === 'object' && variant.is_custom
      const label = `${name}${isCustom ? ' · Custom' : ''}`
      return <Fragment key={`${name}:${index}`}>
        <span title={label} className={`inline-block min-w-0 max-w-full truncate rounded-md border px-1.5 py-0.5 text-[10px] font-bold leading-tight ${variantColor(variant)}`}>{name}</span>
        {isCustom && <span className="badge-yellow inline-block shrink-0 rounded-md border border-yellow/40 px-1.5 py-0.5 text-[10px] font-bold leading-tight">Custom</span>}
      </Fragment>
    })}
    {entries.length > visibleCount && <VariantOverflowButton entries={entries} cardName={cardName} />}
  </div>
}

/** Shared full-width card title above left metadata, right source-aware price, and single-line finish tags. */
export default function CardSummary({ card = {}, name = card.name, setNumber, languageLabel, price, variants = [], maxVariants = 2, availability = card.availability || [], shopAvailability = card.shop_availability || [], detail, accessory, onNameClick, nameLabel, heading: Heading = 'h2', className = '' }) {
  const set = card.set_ref?.name || card.set?.name || card.set_id
  const number = card.localId ?? card.number
  const identity = [setNumber || (number != null ? `#${number}` : ''), languageLabel || card.lang?.toUpperCase()].filter(Boolean).join(' · ')
  const sources = variants.length ? availability.filter(source => variants.some(variant => {
    const key = typeof variant === 'object' ? variant.key || variant.variant_key : null
    return key ? source.variant_key === key : source.variant === variantDisplayName(variant)
  })) : availability
  const shopSources = variants.length ? shopAvailability.filter(source => {
    if (!source.variant_key) return true
    const normalizedSourceKey = String(source.variant_key).toLowerCase().replace(/[_-]+/g, ' ').trim()
    return variants.some(variant => {
      const key = typeof variant === 'object' ? variant.key || variant.variant_key : null
      if (key) return source.variant_key === key
      const label = variantDisplayName(variant).toLowerCase().replace(/[_-]+/g, ' ').trim()
      return (
        normalizedSourceKey === label
        || (normalizedSourceKey === 'reverse' && label.includes('reverse'))
        || (normalizedSourceKey === 'holo' && label.includes('holo') && !label.includes('reverse'))
        || (normalizedSourceKey === 'normal' && label.includes('normal') && !label.includes('reverse'))
        || (normalizedSourceKey === 'first edition' && /first|1st/.test(label))
      )
    })
  }) : shopAvailability
  return <div className={`card-summary grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 ${className}`}>
    {name && (
      <div className="card-summary-title col-span-full flex min-w-0 items-center gap-1.5">
        <Heading className="min-w-0 flex-1 truncate text-sm font-bold leading-tight text-text-primary" title={name}>
          {onNameClick ? <button type="button" className="block w-full truncate text-left hover:text-brand-red focus-visible:outline-brand-red" aria-label={nameLabel} onClick={onNameClick}>{name}</button> : name}
        </Heading>
        <AvailabilityHint sources={sources} shopSources={shopSources} cardName={name} />
      </div>
    )}
    <div className="card-summary-identity min-w-0 space-y-0.5">
      {set && <p className="truncate text-[10px] leading-tight text-text-muted" title={set}>{set}</p>}
      {identity && <p className="truncate text-[10px] font-semibold leading-tight text-text-secondary" title={identity}>{identity}</p>}
      <SetReleaseDate card={card} compact className="truncate leading-tight" />
      {detail && <div className="truncate text-[10px] text-text-muted" title={typeof detail === 'string' ? detail : undefined}>{detail}</div>}
    </div>
    <div className="card-summary-value flex min-w-0 flex-col items-end gap-1 text-right">
      <div className="card-summary-price max-w-full text-green">{price === undefined ? <CardPrice card={card} className="card-price-highlight" /> : price}</div>
      {accessory}
    </div>
    <VariantTags variants={variants} max={maxVariants} cardName={name} className="col-span-full pt-0.5" />
  </div>
}

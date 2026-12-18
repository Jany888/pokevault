import { Fragment } from 'react'
import CardPrice from '../CardPrice'
import SetReleaseDate from '../SetReleaseDate'
import { VARIANT_PILL_META } from '../../utils/cardVariants'
import AvailabilityHint from './AvailabilityHint'

function variantColor(variant) {
  const name = typeof variant === 'string' ? variant : variant.name || variant.label || ''
  const type = typeof variant === 'object' ? variant.type || variant.details?.type : ''
  if (name === 'Custom') return 'badge-yellow border-yellow/40'
  const canonical = /reverse|expansion stamp/i.test(name) || type === 'reverse' ? 'Reverse Holo'
    : /first edition|1st edition/i.test(name) ? 'First Edition'
      : /holo/i.test(name) || type === 'holo' ? 'Holo' : name
  return VARIANT_PILL_META[canonical]?.className || 'border-teal-500 bg-teal-700 text-white'
}

export function VariantTags({ variants = [], max = 4, className = '' }) {
  const entries = variants.filter(Boolean)
  return <div className={`card-variant-tags flex min-w-0 flex-wrap gap-1 ${className}`}>
    {entries.slice(0, max).map((variant, index) => {
      const name = typeof variant === 'string' ? variant : variant.name || variant.label
      const label = `${name}${variant.is_custom ? ' · Custom' : ''}`
      return <Fragment key={`${name}:${index}`}><span title={label} className={`block min-w-0 max-w-full truncate rounded-md border px-1.5 py-1 text-[10px] font-bold leading-tight ${variantColor(variant)}`}>{name}</span>
        {variant.is_custom && <span className="badge-yellow max-w-full truncate rounded-md border border-yellow/40 px-1.5 py-1 text-[10px] font-bold leading-tight">Custom</span>}</Fragment>
    })}
    {entries.length > max && <span className="max-w-full truncate rounded-md border border-border bg-bg-elevated px-1.5 py-1 text-[10px] font-bold text-text-secondary" title={entries.slice(max).map(item => typeof item === 'string' ? item : item.name || item.label).join(', ')}>+{entries.length - max}</span>}
  </div>
}

/** Shared card identity at left; source-aware price and finish tags at right. */
export default function CardSummary({ card = {}, name = card.name, setNumber, languageLabel, price, variants = [], availability = card.availability || [], shopAvailability = card.shop_availability || [], detail, accessory, onNameClick, nameLabel, heading: Heading = 'h2', className = '' }) {
  const set = card.set_ref?.name || card.set?.name || card.set_id
  const number = card.localId ?? card.number
  const identity = [setNumber || (number != null ? `#${number}` : ''), languageLabel || card.lang?.toUpperCase()].filter(Boolean).join(' · ')
  const sources = variants.length ? availability.filter(source => variants.some(variant => {
    const key = typeof variant === 'object' ? variant.key || variant.variant_key : null
    return key ? source.variant_key === key : source.variant === (typeof variant === 'string' ? variant : variant.name || variant.label)
  })) : availability
  const shopSources = variants.length ? shopAvailability.filter(source => {
    if (!source.variant_key) return true
    const normalizedSourceKey = String(source.variant_key).toLowerCase().replace(/[_-]+/g, ' ').trim()
    return variants.some(variant => {
      const key = typeof variant === 'object' ? variant.key || variant.variant_key : null
      if (key) return source.variant_key === key
      const label = (typeof variant === 'string' ? variant : variant.name || variant.label || '').toLowerCase().replace(/[_-]+/g, ' ').trim()
      return (
        normalizedSourceKey === label
        || (normalizedSourceKey === 'reverse' && label.includes('reverse'))
        || (normalizedSourceKey === 'holo' && label.includes('holo') && !label.includes('reverse'))
        || (normalizedSourceKey === 'normal' && label.includes('normal') && !label.includes('reverse'))
        || (normalizedSourceKey === 'first edition' && /first|1st/.test(label))
      )
    })
  }) : shopAvailability
  return <div className={`card-summary grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,.85fr)] items-start gap-2 ${className}`}>
    <div className="card-summary-identity min-w-0 space-y-1">
      {name && <div className="flex min-w-0 items-center gap-1.5"><Heading className="min-w-0 flex-1 truncate text-sm font-bold leading-tight text-text-primary" title={name}>{onNameClick ? <button type="button" className="block w-full truncate text-left hover:text-brand-red focus-visible:outline-brand-red" aria-label={nameLabel} onClick={onNameClick}>{name}</button> : name}</Heading><AvailabilityHint sources={sources} shopSources={shopSources} cardName={name} /></div>}
      {set && <p className="truncate text-[10px] leading-tight text-text-muted" title={set}>{set}</p>}
      {identity && <p className="truncate text-[10px] font-semibold leading-tight text-text-secondary" title={identity}>{identity}</p>}
      <SetReleaseDate card={card} compact className="truncate leading-tight" />
      {detail && <div className="truncate text-[10px] text-text-muted" title={typeof detail === 'string' ? detail : undefined}>{detail}</div>}
    </div>
    <div className="card-summary-value flex min-w-0 flex-col items-end gap-1.5 text-right">
      <div className="card-summary-price max-w-full text-green">{price === undefined ? <CardPrice card={card} className="card-price-highlight" /> : price}</div>
      <VariantTags variants={variants} className="justify-end" />
      {accessory}
    </div>
  </div>
}

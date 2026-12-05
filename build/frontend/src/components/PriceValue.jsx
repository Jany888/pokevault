import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { TrendingUp, Library, Pencil } from 'lucide-react'
import { useSettings } from '../contexts/SettingsContext'

/** Amounts in catalogue quotes are already converted by the server. */
export default function PriceValue({ amount, quote, currency, className = '', children, unpriced = '—', showEuro = true, showFallback = true, showSource = true }) {
  const { formatCataloguePrice, currency: selectedCurrency, settings } = useSettings()
  if (quote?.fallback_language && settings?.cross_language_price_fallback === 'false') {
    quote = null
    amount = null
  }
  const anchor = useRef(null)
  const tooltip = useRef(null)
  const focusFrame = useRef(null)
  const tooltipId = useId()
  const [position, setPosition] = useState(null)
  const code = quote?.currency || currency || selectedCurrency || 'EUR'
  const value = quote ? quote.amount : amount
  const display = children ?? (value == null ? quote?.unavailable_reason ? 'Conversion unavailable' : unpriced : formatCataloguePrice(value, code))
  const open = () => {
    if (!quote || !anchor.current) return
    window.dispatchEvent(new CustomEvent('catalogue-price-open', { detail: tooltipId }))
    const box = anchor.current.getBoundingClientRect()
    const width = Math.min(280, window.innerWidth - 24)
    setPosition({ width, left: Math.max(12, Math.min(box.left + box.width / 2 - width / 2, window.innerWidth - width - 12)),
      top: box.top >= 300 ? box.top - 10 : box.bottom + 10, above: box.top >= 300 })
  }
  const cancelFocusOpen = () => {
    if (focusFrame.current != null) cancelAnimationFrame(focusFrame.current)
    focusFrame.current = null
  }
  const openOnFocus = () => {
    cancelFocusOpen()
    // Focusing an off-screen price scrolls the page first. Open after that
    // scroll settles so the tooltip is positioned correctly and stays visible.
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = requestAnimationFrame(() => {
        focusFrame.current = null
        if (document.activeElement === anchor.current) open()
      })
    })
  }
  useEffect(() => () => {
    if (focusFrame.current != null) cancelAnimationFrame(focusFrame.current)
  }, [])
  useEffect(() => {
    if (!position) return undefined
    const close = () => setPosition(null)
    const outside = event => { if (!anchor.current?.contains(event.target) && !tooltip.current?.contains(event.target)) close() }
    const anotherPrice = event => { if (event.detail !== tooltipId) close() }
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('catalogue-price-open', anotherPrice)
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); window.removeEventListener('pointerdown', outside, true); window.removeEventListener('catalogue-price-open', anotherPrice) }
  }, [position, tooltipId])
  const sourceLabel = quote?.source_currency ? ` ${quote.source_currency}` : ''
  const history = () => {
    if (!quote?.source_url) { open(); return }
    cancelFocusOpen()
    setPosition(null)
    window.dispatchEvent(new CustomEvent('catalogue-price-history', { detail: quote }))
  }

  return <span className={`inline-flex max-w-full flex-wrap items-baseline gap-x-1.5 gap-y-0.5 ${className}`} data-price-currency={code}>
    <span ref={anchor} style={{ overflowWrap: 'anywhere' }} className={`relative inline-block max-w-full ${quote ? `z-30 ${quote.source_url ? 'cursor-pointer decoration-dotted underline-offset-4 hover:underline' : 'cursor-help'} rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-red` : ''}`}
      tabIndex={quote ? 0 : undefined} aria-describedby={position ? tooltipId : undefined}
      role={quote?.source_url ? 'button' : undefined} aria-label={quote?.source_url ? `View ${quote.price_condition || 'RAW'} price history` : undefined}
      onMouseEnter={open} onMouseLeave={() => { if (document.activeElement !== anchor.current) setPosition(null) }}
      onFocus={openOnFocus} onBlur={() => { cancelFocusOpen(); setPosition(null) }}
      onClick={event => { if (quote) { event.stopPropagation(); history() } }}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); cancelFocusOpen(); setPosition(null) }
        if (quote && ['Enter', ' '].includes(event.key)) { event.preventDefault(); event.stopPropagation(); history() }
      }}>{display}</span>
    {showEuro && code !== 'EUR' && (quote?.eur_quote
      ? <PriceValue showSource={false} quote={quote.eur_quote} currency="EUR" showEuro={false} showFallback={false} className="text-[0.8em] font-medium text-text-secondary" />
      : <span className="text-[0.8em] font-medium text-text-muted">EUR —</span>)}
    {showSource && quote?.price_provider && <span className="inline-flex shrink-0 self-center text-[0.75em] text-text-secondary" title={`Price source: ${quote.price_provider}`} aria-label={`Price source: ${quote.price_provider}`}>{quote.price_provider === 'Manual' ? <Pencil size={12} /> : quote.price_provider === 'PriceCharting' ? <TrendingUp size={12} /> : <Library size={12} />}</span>}
    {showFallback && quote?.fallback_language && <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1 py-0.5 text-[9px] font-bold leading-tight text-amber-500" title="Price borrowed from the matching English card">EN fallback</span>}
    {showFallback && quote?.price_stale && <span className="rounded border border-border px-1 py-0.5 text-[9px] text-text-muted" title="Using an older cached PriceCharting guide">Cached guide</span>}
    {position && quote && createPortal(<div ref={tooltip} id={tooltipId} role="tooltip" onClick={event => event.stopPropagation()} className="pointer-events-none fixed z-[100] rounded-xl border border-border bg-bg-elevated p-3 text-left text-xs leading-relaxed text-text-primary shadow-xl"
      style={{ left: position.left, top: position.top, width: position.width, transform: position.above ? 'translateY(-100%)' : undefined }}>
      <p className="font-bold">Currency conversion · Median of buy / sell</p>
      {quote.fallback_language && <p className="mt-1 text-yellow">English price fallback{quote.fallback_card_name ? `: ${quote.fallback_card_name}` : ''}{quote.fallback_card_id ? ` (${quote.fallback_card_id})` : ''}. This is an English price estimate.</p>}
      {quote.source_amount != null && <p className="mt-1 text-text-secondary">{quote.source}: {formatCataloguePrice(quote.source_amount, quote.source_currency)}</p>}
      {quote.price_checked_at && <p className="mt-1 text-[10px] text-text-muted">Price guide checked: {new Date(quote.price_checked_at).toLocaleString()}</p>}
      {quote.grade_estimate && <p className="mt-1 text-yellow">General grade estimate across grading companies.</p>}
      {quote.source_url && <a className="pointer-events-auto mt-1 inline-block text-brand-red underline" href={quote.source_url} target="_blank" rel="noopener noreferrer">{quote.price_provider === 'TCGCollector' ? 'TCGCollector card' : 'PriceCharting guide'}</a>}
      {quote.source_url && <p className="mt-1 text-[10px] text-text-secondary">Click the price to view its history graph.</p>}
      {quote.amount != null ? <dl className="mt-2 space-y-1">
        <div className="flex justify-between gap-2"><dt>Bank buys{sourceLabel}</dt><dd className="font-semibold">{formatCataloguePrice(quote.bank_buy, code)}</dd></div>
        <div className="flex justify-between gap-2"><dt>Bank sells{sourceLabel}</dt><dd className="font-semibold">{formatCataloguePrice(quote.bank_sell, code)}</dd></div>
        <div className="flex justify-between gap-2 border-t border-border pt-1"><dt>Median</dt><dd className="font-bold">{formatCataloguePrice(quote.amount, code)}</dd></div>
      </dl> : <p className="mt-2 text-yellow">Conversion unavailable</p>}
      {quote.amount != null && <p className="mt-1 text-[10px] text-text-secondary">Calculated before rounding.</p>}
      {quote.provider_date && <p className="mt-2 text-[10px] text-text-secondary">Exchange rate date: {quote.provider_date}{quote.stale ? ' · cached rates (refresh unavailable)' : ''}</p>}
      {quote.incomplete && <p className="mt-1 text-[10px] text-yellow">Unpriced copies are excluded.</p>}
      {quote.includes_fallback && <p className="mt-1 text-[10px] text-yellow">Includes English price estimates.</p>}
      {quote.includes_grade_estimates && <p className="mt-1 text-[10px] text-yellow">Includes general grade estimates across grading companies.</p>}
    </div>, document.body)}
  </span>
}


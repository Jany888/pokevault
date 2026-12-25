import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { TrendingUp, Library, Pencil, Clock, ArrowRightLeft, ExternalLink } from 'lucide-react'
import { useSettings } from '../contexts/SettingsContext'

function formatHoverTimestamp(value) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatRateValue(rate) {
  if (rate == null || !Number.isFinite(Number(rate)) || Number(rate) <= 0) return null
  const num = Number(rate)
  return num >= 10 ? num.toFixed(2) : num >= 1 ? num.toFixed(4) : num.toFixed(4)
}

/** Amounts in catalogue quotes are already converted by the server. */
export default function PriceValue({ amount, quote, currency, className = '', children, unpriced = '—', showEuro = true, showFallback = true, showSource = true, variantPrices = null }) {
  const { formatCataloguePrice, currency: selectedCurrency, settings } = useSettings()
  if (quote?.fallback_language && settings?.cross_language_price_fallback === 'false') {
    quote = null
    amount = null
  }
  const anchor = useRef(null)
  const tooltip = useRef(null)
  const focusFrame = useRef(null)
  const closeTimer = useRef(null)
  const tooltipId = useId()
  const [position, setPosition] = useState(null)
  const code = quote?.currency || currency || selectedCurrency || 'EUR'
  const value = quote ? quote.amount : amount
  const display = children ?? (value == null ? quote?.unavailable_reason ? 'Conversion unavailable' : unpriced : formatCataloguePrice(value, code))
  const hasVariants = Array.isArray(variantPrices) && variantPrices.length > 1
  const hasHoverInfo = Boolean(quote || hasVariants)

  const clearCloseTimer = () => {
    if (closeTimer.current != null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  const open = () => {
    clearCloseTimer()
    if (!hasHoverInfo || !anchor.current) return
    window.dispatchEvent(new CustomEvent('catalogue-price-open', { detail: tooltipId }))
    const box = anchor.current.getBoundingClientRect()
    const width = Math.min(312, window.innerWidth - 24)
    const above = box.top > window.innerHeight - 320 && box.top > 220
    setPosition({
      width,
      left: Math.max(12, Math.min(box.left + box.width / 2 - width / 2, window.innerWidth - width - 12)),
      top: above ? box.top - 10 : box.bottom + 10,
      above,
    })
  }

  const scheduleClose = () => {
    clearCloseTimer()
    closeTimer.current = setTimeout(() => {
      if (document.activeElement !== anchor.current && !tooltip.current?.contains(document.activeElement)) {
        setPosition(null)
      }
    }, 140)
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
    cancelFocusOpen()
    clearCloseTimer()
  }, [])

  useEffect(() => {
    if (!position) return undefined
    const close = event => {
      if (event?.type === 'scroll' && tooltip.current?.contains(event.target)) return
      clearCloseTimer()
      setPosition(null)
    }
    const outside = event => { if (!anchor.current?.contains(event.target) && !tooltip.current?.contains(event.target)) close() }
    const anotherPrice = event => { if (event.detail !== tooltipId) close() }
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('catalogue-price-open', anotherPrice)
    return () => {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('catalogue-price-open', anotherPrice)
    }
  }, [position, tooltipId])

  const sourceLabel = quote?.source_currency ? ` ${quote.source_currency}` : ''
  const isConverted = Boolean(quote?.source_currency && quote.source_currency !== code)
  const effectiveRate = isConverted
    ? (quote?.conversion_rate ?? (quote?.amount != null && quote?.source_amount > 0 ? quote.amount / quote.source_amount : null))
    : null
  const formattedRate = formatRateValue(effectiveRate)
  const priceFetched = formatHoverTimestamp(quote?.price_checked_at)
  const rateFetched = formatHoverTimestamp(quote?.rate_synced_at)

  const history = () => {
    if (!quote?.source_url) { open(); return }
    cancelFocusOpen()
    clearCloseTimer()
    setPosition(null)
    window.dispatchEvent(new CustomEvent('catalogue-price-history', { detail: quote }))
  }

  return <span className={`inline-flex max-w-full flex-wrap items-baseline gap-x-1.5 gap-y-0.5 ${className}`} data-price-currency={code}>
    <span ref={anchor} style={{ overflowWrap: 'anywhere' }} className={`relative inline-block max-w-full ${hasHoverInfo ? `z-30 ${quote?.source_url ? 'cursor-pointer decoration-dotted underline-offset-4 hover:underline' : 'cursor-help'} rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-red` : ''}`}
      tabIndex={hasHoverInfo ? 0 : undefined} aria-describedby={position ? tooltipId : undefined}
      role={quote?.source_url ? 'button' : undefined} aria-label={quote?.source_url ? `View ${quote.price_condition || 'RAW'} price history` : undefined}
      onMouseEnter={open} onMouseLeave={scheduleClose}
      onFocus={openOnFocus} onBlur={() => { cancelFocusOpen(); scheduleClose() }}
      onClick={event => { if (hasHoverInfo) { event.stopPropagation(); history() } }}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); cancelFocusOpen(); clearCloseTimer(); setPosition(null) }
        if (hasHoverInfo && ['Enter', ' '].includes(event.key)) { event.preventDefault(); event.stopPropagation(); history() }
      }}>{display}</span>
    {showEuro && code !== 'EUR' && (quote?.eur_quote
      ? <PriceValue showSource={false} quote={quote.eur_quote} currency="EUR" showEuro={false} showFallback={false} className="text-[0.8em] font-medium text-text-secondary" />
      : <span className="text-[0.8em] font-medium text-text-muted">EUR —</span>)}
    {showSource && quote?.price_provider && <span className="inline-flex shrink-0 self-center text-[0.75em] text-text-secondary" title={`Price source: ${quote.price_provider}`} aria-label={`Price source: ${quote.price_provider}`}>{quote.price_provider === 'Manual' ? <Pencil size={12} /> : quote.price_provider === 'PriceCharting' ? <TrendingUp size={12} /> : <Library size={12} />}</span>}
    {showFallback && quote?.fallback_language && <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1 py-0.5 text-[9px] font-bold leading-tight text-amber-500" title="Price borrowed from the matching English card">EN fallback</span>}
    {showFallback && quote?.price_stale && <span className="rounded border border-border px-1 py-0.5 text-[9px] text-text-muted" title="Using an older cached PriceCharting guide">Cached guide</span>}
    {position && hasHoverInfo && createPortal(<div
      ref={tooltip}
      id={tooltipId}
      role="tooltip"
      data-price-popover="true"
      onMouseEnter={clearCloseTimer}
      onMouseLeave={scheduleClose}
      onClick={event => event.stopPropagation()}
      className="fixed z-[115] max-h-[min(78vh,430px)] overflow-y-auto rounded-xl border border-border bg-bg-elevated p-3 text-left text-xs leading-snug text-text-primary shadow-2xl"
      style={{ left: position.left, top: position.top, width: position.width, transform: position.above ? 'translateY(-100%)' : undefined }}
    >
      {/* Header: source + primary converted / source amount */}
      <div className="flex items-start justify-between gap-3 border-b border-border/80 pb-2">
        <div className="min-w-0 space-y-0.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
            {quote?.source || (hasVariants ? 'Variant prices' : 'Market estimate')}
          </p>
          {quote?.source_amount != null && isConverted && (
            <p className="text-[11px] font-medium text-text-secondary tabular-nums">
              Source: <span className="font-semibold text-text-primary">{formatCataloguePrice(quote.source_amount, quote.source_currency)}</span>
            </p>
          )}
          {quote?.source_amount != null && !isConverted && (
            <p className="text-[11px] font-medium text-text-secondary">
              {quote.rate_label || 'Direct market price'}
            </p>
          )}
        </div>
        {value != null && (
          <div className="shrink-0 text-right tabular-nums">
            <p className="text-sm font-extrabold leading-tight text-green">{formatCataloguePrice(value, code)}</p>
            {hasVariants && <p className="text-[10px] text-text-muted">Lowest variant</p>}
          </div>
        )}
      </div>

      {/* Notices (EN fallback / grade estimate / incomplete) */}
      {(quote?.fallback_language || quote?.grade_estimate || quote?.incomplete || quote?.includes_fallback || quote?.includes_grade_estimates) && (
        <div className="mt-2 space-y-1 rounded-lg border border-yellow/30 bg-yellow/10 px-2 py-1.5 text-[10px] text-yellow">
          {quote.fallback_language && <p>English price fallback{quote.fallback_card_name ? `: ${quote.fallback_card_name}` : ''}{quote.fallback_card_id ? ` (${quote.fallback_card_id})` : ''}.</p>}
          {quote.grade_estimate && <p>General grade estimate across grading companies.</p>}
          {quote.incomplete && <p>Unpriced copies are excluded.</p>}
          {quote.includes_fallback && <p>Includes English price estimates.</p>}
          {quote.includes_grade_estimates && <p>Includes general grade estimates across grading companies.</p>}
        </div>
      )}

      {/* Multi-variant price breakdown (CataloguePicker) */}
      {hasVariants && (
        <div className="mt-2 rounded-lg border border-border bg-bg-card/80 p-2">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider text-text-muted">
            <span>All variants ({variantPrices.length})</span>
            <span>Price</span>
          </div>
          <ul className="max-h-36 space-y-1 overflow-y-auto pr-0.5 text-[11px]">
            {variantPrices.map((item, index) => (
              <li key={item.key || `${item.name}:${index}`} className={`flex items-center justify-between gap-2 rounded px-1.5 py-0.5 ${item.isDisplayed ? 'bg-green/10 font-semibold text-text-primary' : 'text-text-secondary'}`}>
                <span className="min-w-0 truncate">{item.name}</span>
                <span className={`shrink-0 tabular-nums ${item.amount != null ? (item.isDisplayed ? 'font-bold text-green' : 'font-semibold text-text-primary') : 'text-text-muted'}`}>
                  {item.amount != null ? formatCataloguePrice(item.amount, item.currency || code) : '—'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Currency conversion breakdown */}
      {quote && (
        quote.amount != null ? (
          <div className="mt-2 rounded-lg border border-border bg-bg-card/80 p-2.5">
            {formattedRate && (
              <div className="mb-2 flex items-center justify-between gap-2 border-b border-border/70 pb-1.5 text-[11px]">
                <span className="inline-flex items-center gap-1 font-semibold text-text-secondary">
                  <ArrowRightLeft size={11} className="shrink-0 text-text-muted" aria-hidden="true" />
                  Conversion rate
                </span>
                <span className="font-mono font-bold text-text-primary tabular-nums">
                  1 {quote.source_currency} = {formattedRate} {code}
                </span>
              </div>
            )}
            <dl className="space-y-1 text-[11px] tabular-nums">
              <div className="flex justify-between gap-2 text-text-secondary"><dt>Bank buys{sourceLabel}</dt><dd className="font-semibold text-text-primary">{formatCataloguePrice(quote.bank_buy, code)}</dd></div>
              <div className="flex justify-between gap-2 text-text-secondary"><dt>Bank sells{sourceLabel}</dt><dd className="font-semibold text-text-primary">{formatCataloguePrice(quote.bank_sell, code)}</dd></div>
              <div className="flex justify-between gap-2 border-t border-border/70 pt-1 text-text-primary"><dt className="font-semibold">Median</dt><dd className="font-bold text-green">{formatCataloguePrice(quote.amount, code)}</dd></div>
            </dl>
            <p className="mt-1.5 text-[10px] text-text-muted">Median of buy / sell · calculated before rounding.</p>
          </div>
        ) : (
          <p className="mt-2 rounded-lg border border-yellow/30 bg-yellow/10 px-2.5 py-1.5 text-[11px] font-medium text-yellow">Conversion unavailable</p>
        )
      )}

      {/* Fetched timestamps + external guide link */}
      {(priceFetched || quote?.provider_date || rateFetched || quote?.source_url) && (
        <div className="mt-2 space-y-1 border-t border-border/80 pt-2 text-[10px] text-text-secondary">
          {priceFetched && (
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-text-muted"><Clock size={10} aria-hidden="true" /> Price fetched</span>
              <span className="font-medium tabular-nums text-text-primary">{priceFetched}</span>
            </div>
          )}
          {(quote?.provider_date || rateFetched) && (
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-text-muted"><ArrowRightLeft size={10} aria-hidden="true" /> Rate fetched</span>
              <span className="text-right font-medium tabular-nums text-text-primary">
                {rateFetched || quote.provider_date}
                {rateFetched && quote?.provider_date && !rateFetched.includes(quote.provider_date) ? ` (${quote.provider_date})` : ''}
                {quote?.stale ? ' · cached' : ''}
              </span>
            </div>
          )}
          {quote?.source_url && (
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-text-muted">Click price for history graph</span>
              <a className="inline-flex shrink-0 items-center gap-1 font-semibold text-blue hover:underline" href={quote.source_url} target="_blank" rel="noopener noreferrer">
                {quote.price_provider === 'TCGCollector' ? 'TCGCollector' : 'PriceCharting'} <ExternalLink size={10} aria-hidden="true" />
              </a>
            </div>
          )}
        </div>
      )}
    </div>, document.body)}
  </span>
}


import { useSettings } from '../contexts/SettingsContext'
import { getPrimaryCardPrice } from '../utils/prices'
import PriceValue from './PriceValue'

/** One price presentation for grids, rows, dialogs, pickers and comparisons. */
export default function CardPrice({ card = {}, variant, className = '' }) {
  card = card || {}
  const { settings, pricePrimary, pricePrimaryField, formatPrice } = useSettings()
  const variants = card.variant_price_quotes
  const hasVariant = variant && variants && Object.hasOwn(variants, variant)
  const hasQuote = hasVariant || Object.hasOwn(card, 'price_quote')
  const quote = hasVariant ? variants[variant] : card.price_quote
  const fallbackDisabled = settings?.cross_language_price_fallback === 'false' && card.price_source_lang
  const effectiveQuote = fallbackDisabled ? null : quote
  const unpricedClass = className.replace(/\bcard-price-highlight\b/g, '').trim()
  if (hasQuote || fallbackDisabled) {
    const hasAmount = effectiveQuote?.amount != null || Boolean(effectiveQuote?.unavailable_reason)
    return <PriceValue quote={effectiveQuote} className={hasAmount ? className : `${unpricedClass} inline-flex min-h-[24px] items-center px-1 text-[11px] font-medium text-text-muted/80`.trim()} />
  }
  const rawPrice = getPrimaryCardPrice(card, variant, pricePrimary, pricePrimaryField)
  if (rawPrice > 0) return <span className={className}>{formatPrice(rawPrice)}</span>
  return <span className={`${unpricedClass} inline-flex min-h-[24px] items-center px-1 text-[11px] font-medium text-text-muted/80`.trim()} title="No market price available">—</span>
}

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
  if (hasQuote || fallbackDisabled) return <PriceValue quote={fallbackDisabled ? null : quote} className={className} />
  const rawPrice = getPrimaryCardPrice(card, variant, pricePrimary, pricePrimaryField)
  return <span className={className}>{rawPrice > 0 ? formatPrice(rawPrice) : '—'}</span>
}

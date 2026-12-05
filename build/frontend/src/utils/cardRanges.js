import { parseCartBuyPrice } from './shoppingCart'
import { getEffectiveCardPrice } from './prices'

const numbers = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
export const printedNumber = value => String(value ?? '').trim().split('/')[0].trim()
export const comparePrintedNumbers = (a, b) => numbers.compare(printedNumber(a), printedNumber(b))

export function rangeState(from, to, kind = 'price') {
  const parse = kind === 'price' ? parseCartBuyPrice : value => {
    const text = printedNumber(value)
    return !text ? null : /^[a-z0-9]{1,30}$/i.test(text) ? text : undefined
  }
  const min = parse(from), max = parse(to)
  const valid = min !== undefined && max !== undefined && (min == null || max == null || (kind === 'price' ? Number(min) <= Number(max) : comparePrintedNumbers(min, max) <= 0))
  return { min, max, valid, active: min != null || max != null }
}

export function matchesRange(value, range, kind = 'price') {
  if (!range.valid) return false
  if (!range.active) return true
  const number = kind === 'price' ? value == null || value === '' ? null : Number(value) : printedNumber(value) || null
  if (number == null || kind === 'price' && !Number.isFinite(number)) return false
  const compare = bound => kind === 'price' ? number - Number(bound) : comparePrintedNumbers(number, bound)
  return (range.min == null || compare(range.min) >= 0) && (range.max == null || compare(range.max) <= 0)
}

/** Use the converted amount shown on the card; an unavailable quote is authoritative. */
export function displayedCardPrice(card, priceField = 'price_trend') {
  if (Object.hasOwn(card || {}, 'price_quote')) return card.price_quote?.amount ?? null
  const price = getEffectiveCardPrice(card, null, priceField)
  return price > 0 ? price : null
}

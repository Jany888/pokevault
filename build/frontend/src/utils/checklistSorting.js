import { compareCardRelease } from './releaseDates'

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

export const LIST_SORT_OPTIONS = [
  ['name_asc', 'Name A–Z'], ['name_desc', 'Name Z–A'],
  ['created_desc', 'Newest created'], ['created_asc', 'Oldest created'],
  ['progress_desc', 'Most collected'], ['progress_asc', 'Least collected'],
  ['value_desc', 'Highest value'], ['value_asc', 'Lowest value'],
]

export const CARD_SORT_OPTIONS = [
  ['release_desc', 'Newest release'], ['release_asc', 'Oldest release'],
  ['number_asc', 'Card number: low to high'], ['number_desc', 'Card number: high to low'],
  ['name_asc', 'Name A–Z'], ['name_desc', 'Name Z–A'],
  ['price_asc', 'Card price: low to high'], ['price_desc', 'Card price: high to low'],
]

export function normalizeListSort(value, fallback = 'created_desc') {
  return LIST_SORT_OPTIONS.some(([key]) => key === value) ? value : fallback
}

export function normalizeCardSort(value, fallback = 'release_desc') {
  return CARD_SORT_OPTIONS.some(([key]) => key === value) ? value : fallback
}

function compareOptional(a, b, sign) {
  if ((a == null) !== (b == null)) return a == null ? 1 : -1
  return a == null ? 0 : sign * (typeof a === 'number' ? a - b : natural.compare(a, b))
}

function createdTime(list) {
  // Backend datetimes are UTC; avoid interpreting a naive ISO value as local time.
  const value = list.created_at
  if (!value) return null
  const time = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value}Z`)
  return Number.isFinite(time) ? time : null
}

function progress(list) {
  return list.required_quantity > 0 ? Math.min(1, list.owned_quantity / list.required_quantity) : 0
}

export function sortChecklistLists(lists, value) {
  const sort = normalizeListSort(value)
  const sign = sort.endsWith('_asc') ? 1 : -1
  return [...lists].sort((a, b) => {
    const tradeOrder = Number(Boolean(b.is_trade_binder)) - Number(Boolean(a.is_trade_binder))
    if (tradeOrder) return tradeOrder
    let order
    if (sort.startsWith('created_')) order = compareOptional(createdTime(a), createdTime(b), sign)
    else if (sort.startsWith('progress_')) order = sign * (progress(a) - progress(b))
    else if (sort.startsWith('value_')) order = compareOptional(a.owned_value, b.owned_value, sign)
    else order = sign * natural.compare(a.name || '', b.name || '')
    return order || (sort.startsWith('created_') ? sign : 1) * natural.compare(String(a.id), String(b.id))
  })
}

export function sortChecklistEntries(entries, value) {
  const sort = normalizeCardSort(value)
  const sign = sort.endsWith('_asc') ? 1 : -1
  return [...entries].sort((a, b) => {
    let order
    if (sort.startsWith('price_')) order = compareOptional(a.price_quote ? a.price_quote.amount : a.price, b.price_quote ? b.price_quote.amount : b.price, sign)
    else if (sort.startsWith('release_')) order = compareCardRelease(a.card, b.card, sign === 1 ? 'asc' : 'desc')
    else if (sort.startsWith('number_')) {
      order = compareOptional(String(a.card.number ?? '').trim() || null, String(b.card.number ?? '').trim() || null, sign)
    } else order = sign * natural.compare(a.card.name || '', b.card.name || '')
    return order || natural.compare(String(a.card.id), String(b.card.id)) || natural.compare(String(a.id ?? a.variant_key), String(b.id ?? b.variant_key))
  })
}

import { CARD_SORT_OPTIONS } from './checklistSorting'

export function normalizeChecklistStatus(value, { collection = false } = {}) {
  if (collection && ['collection', 'for_trade', 'hidden'].includes(value)) return value
  return ['all', 'owned', 'missing'].includes(value) ? value : collection ? 'collection' : 'all'
}

/** Extra owned copies of this variant can be offered for trade in collections. */
export function tradeCopies(entry) {
  return Math.max(0, Math.trunc(Number(entry.owned_quantity) || 0) - 1)
}

export function hasTradeCopies(entry) {
  return tradeCopies(entry) > 0
}

export function checklistOwnership(entry) {
  const owned = Math.max(0, Number(entry.owned_quantity) || 0)
  const required = Math.max(1, Number(entry.required_quantity) || 1)
  return owned === 0 ? 'missing' : owned >= required ? 'owned' : 'partial'
}

export function matchesChecklistStatus(entry, status) {
  if (status === 'all') return true
  if (status === 'hidden') return Boolean(entry.is_hidden)
  if (entry.is_hidden) return false
  if (status === 'for_trade') return hasTradeCopies(entry)
  const state = checklistOwnership(entry)
  return status === 'owned' ? state !== 'missing' : status === 'missing' ? state !== 'owned' : true
}

/** Share the current list/filter using the site's own origin, without credentials. */
export function checklistShareUrl(href, { status, search = '' } = {}) {
  const url = new URL(href)
  url.username = ''
  url.password = ''
  const language = url.searchParams.get('lang')
  const sort = url.searchParams.get('card_sort')
  const ranges = ['min_price', 'max_price', 'min_number', 'max_number'].map(key => [key, url.searchParams.get(key)])
  url.search = ''
  url.hash = ''
  const collection = /^\/collection\/[^/]+\/?$/.test(url.pathname)
  const filter = normalizeChecklistStatus(status, { collection })
  if (filter !== (collection ? 'collection' : 'all')) url.searchParams.set('status', filter)
  if (search.trim()) url.searchParams.set('card_q', search.trim())
  if (language) url.searchParams.set('lang', language)
  if (CARD_SORT_OPTIONS.some(([value]) => value === sort)) url.searchParams.set('card_sort', sort)
  if (collection) for (const [key, value] of ranges) if (value) url.searchParams.set(key, value)
  return url.toString()
}

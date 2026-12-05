export const GUEST_CART_KEY = 'shopping-cart-session-v1'
export const MAX_CART_ITEMS = 200
export const GUEST_CART_SCOPE_KEY = 'shopping-cart-scope-v1'
export const CART_BUY_PERCENTAGES = [100, 95, 90, 85, 80, 75, 70]
export const cartBuyPercent = value => CART_BUY_PERCENTAGES.includes(Number(value)) ? Number(value) : 100
const AVAILABILITY_PREFIX = 'pokevault:cart-found:v1:'

// Old snapshots may contain shared availability. Only this browser's marks count.
export const withoutCartAvailability = items => cartItems(items).map(item => ({ ...item, available: false, available_quantity: 0 }))

export function guestCartScope(storage) {
  try {
    const existing = storage.getItem(GUEST_CART_SCOPE_KEY)
    if (existing) return existing
    const scope = `guest:${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`}`
    storage.setItem(GUEST_CART_SCOPE_KEY, scope)
    return scope
  } catch { return `guest:${Date.now()}-${Math.random()}` }
}

export function readCartAvailability(storage, scope, fallback = []) {
  const counts = readCartAvailabilityCounts(storage, scope, Object.fromEntries(fallback.map(key => [key, true])))
  return Object.keys(counts)
}

export function readCartAvailabilityCounts(storage, scope, fallback = {}) {
  try {
    const value = JSON.parse(storage.getItem(AVAILABILITY_PREFIX + scope) || '[]')
    // An old key-only mark meant every requested copy was found. Preserve it
    // until this device next updates the mark, when it becomes an exact count.
    const entries = Array.isArray(value) ? value.filter(key => typeof key === 'string').map(key => [key, true]) : Object.entries(value || {})
    return Object.fromEntries(entries.filter(([key, count]) => key.length <= 1200 && (count === true || Number.isInteger(count) && count > 0 && count <= 99)).slice(0, MAX_CART_ITEMS))
  } catch { return fallback }
}

export function writeCartAvailability(storage, scope, keys) {
  return writeCartAvailabilityCounts(storage, scope, Object.fromEntries([...new Set(keys)].slice(0, MAX_CART_ITEMS).map(key => [key, true])))
}

export function writeCartAvailabilityCounts(storage, scope, counts) {
  try {
    storage.setItem(AVAILABILITY_PREFIX + scope, JSON.stringify(Object.fromEntries(Object.entries(counts).filter(([, count]) => count === true || Number.isInteger(count) && count > 0 && count <= 99).slice(0, MAX_CART_ITEMS))))
    return true
  } catch { return false }
}

export function cartAvailableQuantity(item) {
  const quantity = Math.max(1, Math.min(99, Math.trunc(Number(item.quantity) || 1)))
  const count = item.available_quantity == null ? item.available ? quantity : 0 : Math.trunc(Number(item.available_quantity) || 0)
  return Math.max(0, Math.min(quantity, count))
}

export const availableCartItems = items => items.filter(item => cartAvailableQuantity(item) > 0).map(item => ({ ...item, quantity: cartAvailableQuantity(item) }))

export function normalizeCartItem(item) {
  const graded = item.kind === 'graded'
  const price = parseCartBuyPrice(item.buy_price)
  const currency = String(item.buy_currency || '').toUpperCase()
  const hasPrice = price != null && /^[A-Z]{3}$/.test(currency)
  return {
    card_id: String(item.card_id || ''), variant_key: String(item.variant_key || ''),
    quantity: Math.max(1, Math.min(99, Math.trunc(Number(item.quantity) || 1))),
    kind: graded ? 'graded' : 'raw', company: graded ? item.company || 'PSA' : 'PSA',
    grade: graded ? String(Number(item.grade) || 10) : '10',
    special: graded ? item.special || 'standard' : 'standard', available: cartAvailableQuantity(item) > 0, available_quantity: cartAvailableQuantity(item),
    buy_price: hasPrice ? price : null, buy_currency: hasPrice ? currency : null,
  }
}

export function parseCartBuyPrice(value) {
  if (value == null || String(value).trim() === '') return null
  const text = String(value).trim().replace(',', '.')
  if (!/^\d{1,9}(?:\.\d{1,4})?$/.test(text)) return undefined
  return String(Number(text))
}

export function cartItemKey(item) {
  const value = normalizeCartItem(item)
  return JSON.stringify([value.card_id, value.variant_key, value.kind, value.company, value.grade, value.special])
}

export function cartItems(value) {
  return Array.isArray(value) ? value.filter(item => item && typeof item.card_id === 'string' && typeof item.variant_key === 'string').slice(0, MAX_CART_ITEMS).map(normalizeCartItem) : []
}

export function addCartItem(items, input) {
  const item = normalizeCartItem(input)
  const key = cartItemKey(item)
  const existing = items.find(row => cartItemKey(row) === key)
  if (existing) {
    if (existing.quantity + item.quantity > 99) throw new Error('A cart line can contain at most 99 copies')
    return items.map(row => row === existing ? { ...row, quantity: row.quantity + item.quantity,
      ...(item.buy_price != null ? { buy_price: item.buy_price, buy_currency: item.buy_currency } : {}) } : row)
  }
  if (items.length >= MAX_CART_ITEMS) throw new Error('A cart can contain up to 200 different cards')
  return [...items, item]
}

/** Merge an entire import atomically, keeping existing manually entered prices. */
export function mergeCartItems(items, incoming) {
  if (!Array.isArray(incoming) || !incoming.length) throw new Error('No cards to add to your cart')
  if (incoming.length > MAX_CART_ITEMS) throw new Error('A cart can contain up to 200 different cards')
  for (const item of incoming) {
    if (!item || typeof item.card_id !== 'string' || !item.card_id.trim() || typeof item.variant_key !== 'string' || !item.variant_key.trim()
      || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) throw new Error('The card list contains an invalid card or quantity')
    if (parseCartBuyPrice(item.buy_price) === undefined || item.buy_price != null && !/^[A-Z]{3}$/.test(item.buy_currency || '')) throw new Error('The card list contains an invalid buy price')
  }
  return withoutCartAvailability(incoming).reduce((result, item) => {
    const existing = result.find(row => cartItemKey(row) === cartItemKey(item))
    const addition = existing?.buy_price != null ? { ...item, buy_price: existing.buy_price, buy_currency: existing.buy_currency } : item
    return addCartItem(result, addition)
  }, withoutCartAvailability(items))
}

export function readGuestCart(storage) {
  try {
    const saved = JSON.parse(storage.getItem(GUEST_CART_KEY) || '[]')
    return cartItems(Array.isArray(saved) ? saved : saved?.items)
  } catch { return [] }
}

export function readGuestBuyPercent(storage) {
  try { return cartBuyPercent(JSON.parse(storage.getItem(GUEST_CART_KEY) || '{}')?.buy_percent) } catch { return 100 }
}

export function writeGuestCart(storage, items, buyPercent = readGuestBuyPercent(storage)) {
  storage.setItem(GUEST_CART_KEY, JSON.stringify({ items: cartItems(items), buy_percent: cartBuyPercent(buyPercent) }))
}

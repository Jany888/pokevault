import { describe, expect, it } from 'vitest'
import { addCartItem, mergeCartItems, cartBuyPercent, cartItemKey, cartItems, GUEST_CART_KEY, guestCartScope, parseCartBuyPrice, readCartAvailability, writeCartAvailability, readCartAvailabilityCounts, writeCartAvailabilityCounts, cartAvailableQuantity, availableCartItems, readGuestBuyPercent, readGuestCart, withoutCartAvailability, writeGuestCart } from './shoppingCart'

const item = { card_id: 'card_en', variant_key: 'reverse holo', kind: 'raw', quantity: 1 }
const storage = () => {
  const values = new Map()
  return { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) }
}

describe('shopping cart session storage and exact line identity', () => {
  it('keeps the target percentage with the session cart while accepting older array-only sessions', () => {
    const session = storage()
    session.setItem(GUEST_CART_KEY, JSON.stringify([item]))
    expect(readGuestCart(session)).toHaveLength(1)
    expect(readGuestBuyPercent(session)).toBe(100)
    writeGuestCart(session, [item], 85)
    expect(readGuestBuyPercent(session)).toBe(85)
    writeGuestCart(session, [{ ...item, quantity: 2 }])
    expect(readGuestBuyPercent(session)).toBe(85)
    expect(readGuestCart(session)[0].quantity).toBe(2)
    expect(readGuestBuyPercent(storage())).toBe(100)
    expect(cartBuyPercent(72)).toBe(100)
  })
  it('preserves buy prices and currencies without changing device availability identity', () => {
    const session = storage()
    const priced = { ...item, buy_price: '12.5', buy_currency: 'EUR' }
    writeGuestCart(session, [priced])
    expect(readGuestCart(session)[0]).toMatchObject({ buy_price: '12.5', buy_currency: 'EUR' })
    expect(cartItemKey(priced)).toBe(cartItemKey(item))
    expect(addCartItem([priced], item)[0]).toMatchObject({ quantity: 2, buy_price: '12.5', buy_currency: 'EUR' })
    expect(addCartItem([priced], { ...item, buy_price: '0', buy_currency: 'USD' })[0]).toMatchObject({ quantity: 2, buy_price: '0', buy_currency: 'USD' })
    expect(withoutCartAvailability([{ ...priced, available: true }])[0]).toMatchObject({ buy_price: '12.5', buy_currency: 'EUR', available: false })
  })

  it('distinguishes blank, free and invalid buy prices and supports a decimal comma', () => {
    expect(parseCartBuyPrice('')).toBeNull()
    expect(parseCartBuyPrice('0')).toBe('0')
    expect(parseCartBuyPrice('12,34')).toBe('12.34')
    expect(parseCartBuyPrice('0.0001')).toBe('0.0001')
    for (const invalid of ['-1', 'NaN', 'Infinity', '1e3', '1000000000', '1.12345', 'hello']) expect(parseCartBuyPrice(invalid)).toBeUndefined()
    expect(cartItems([item])[0]).toMatchObject({ buy_price: null, buy_currency: null })
  })
  it('keeps one guest cart per session and replaces rather than merges shared carts', () => {
    const first = storage(), second = storage()
    writeGuestCart(first, [item])
    expect(readGuestCart(second)).toEqual([])
    writeGuestCart(first, [{ ...item, card_id: 'another_ja' }])
    expect(readGuestCart(first).map(row => row.card_id)).toEqual(['another_ja'])
    writeGuestCart(first, [])
    expect(readGuestCart(first)).toEqual([])
  })

  it('combines quantities only for the same card, language, finish and condition', () => {
    let items = addCartItem([], item)
    items = addCartItem(items, { ...item, quantity: 2 })
    expect(items[0].quantity).toBe(3)
    items = addCartItem(items, { ...item, kind: 'graded', company: 'PSA', grade: '10' })
    items = addCartItem(items, { ...item, variant_key: 'normal' })
    items = addCartItem(items, { ...item, card_id: 'card_ja' })
    expect(items).toHaveLength(4)
    expect(new Set(items.map(cartItemKey)).size).toBe(4)
    expect(cartItemKey({ ...item, company: 'CGC', grade: '9', special: 'pristine' })).toBe(cartItemKey(item))
  })

  it('rejects overflowing additions and handles malformed stored data', () => {
    expect(() => addCartItem([{ ...item, quantity: 99 }], item)).toThrow('99')
    expect(() => addCartItem(Array.from({ length: 200 }, (_, index) => ({ ...item, card_id: String(index) })), item)).toThrow('200')
    const session = storage()
    session.setItem(GUEST_CART_KEY, 'broken json')
    expect(readGuestCart(session)).toEqual([])
    expect(cartItems([null, {}, item])).toHaveLength(1)
    expect(cartItems([{ ...item, private_notes: 'not part of a cart' }])[0]).not.toHaveProperty('private_notes')
  })

  it('merges snapshot quantities without replacing existing prices or importing found counts', () => {
    const current = [{ ...item, quantity: 2, buy_price: '0', buy_currency: 'EUR' }]
    const incoming = [{ ...item, quantity: 3, buy_price: '9', buy_currency: 'USD', available: true, available_quantity: 2 },
      { ...item, card_id: 'card_ja', quantity: 2, kind: 'graded', company: 'CGC', grade: '9.5', buy_price: '20', buy_currency: 'USD' }]
    const merged = mergeCartItems(current, incoming)
    expect(merged).toHaveLength(2)
    expect(merged[0]).toMatchObject({ quantity: 5, buy_price: '0', buy_currency: 'EUR', available: false, available_quantity: 0 })
    expect(merged[1]).toMatchObject({ quantity: 2, kind: 'graded', company: 'CGC', grade: '9.5', buy_price: '20', buy_currency: 'USD' })
    expect(current[0].quantity).toBe(2)
    expect(incoming[0].available_quantity).toBe(2)
    expect(mergeCartItems([{ ...item }], [incoming[0]])[0]).toMatchObject({ buy_price: '9', buy_currency: 'USD' })
  })

  it('rejects an entire merge on overflow or malformed data without modifying the cart', () => {
    const current = [{ ...item, quantity: 99 }]
    const original = structuredClone(current)
    expect(() => mergeCartItems(current, [{ ...item, card_id: 'new' }, item])).toThrow('99')
    expect(current).toEqual(original)
    const full = Array.from({ length: 200 }, (_, i) => ({ ...item, card_id: String(i) }))
    expect(() => mergeCartItems(full, [item])).toThrow('200')
    for (const incoming of [[], null, [{ ...item, quantity: 100 }], [{ ...item, quantity: 1.5 }], [{ ...item, card_id: '' }], [{ ...item, buy_price: '-1', buy_currency: 'USD' }]]) expect(() => mergeCartItems(current, incoming)).toThrow()
    expect(() => mergeCartItems([], Array.from({ length: 201 }, () => item))).toThrow('200')
  })

  it('keeps found marks on the current device and separate for each cart', () => {
    const first = storage(), anotherDevice = storage()
    const key = cartItemKey(item)
    expect(writeCartAvailability(first, 'shared:a', [key])).toBe(true)
    expect(readCartAvailability(first, 'shared:a')).toEqual([key])
    expect(readCartAvailability(first, 'admin:1')).toEqual([])
    expect(readCartAvailability(anotherDevice, 'shared:a')).toEqual([])
    expect(withoutCartAvailability([{ ...item, available: true }])[0].available).toBe(false)
    expect(cartItemKey({ ...item, available: true })).toBe(key)
  })

  it('stores exact found quantities locally and accepts older all-copies marks', () => {
    const device = storage(), key = cartItemKey(item)
    writeCartAvailabilityCounts(device, 'admin:1', { [key]: 1 })
    expect(readCartAvailabilityCounts(device, 'admin:1')).toEqual({ [key]: 1 })
    expect(readCartAvailability(device, 'admin:1')).toEqual([key])
    expect(readCartAvailabilityCounts(device, 'shared:other')).toEqual({})
    expect(cartAvailableQuantity({ ...item, quantity: 2, available_quantity: 1 })).toBe(1)
    expect(cartAvailableQuantity({ ...item, quantity: 1, available_quantity: 2 })).toBe(1)
    expect(cartAvailableQuantity({ ...item, quantity: 2, available: true })).toBe(2)
    expect(availableCartItems([{ ...item, quantity: 2, available_quantity: 1 }])[0].quantity).toBe(1)
    expect(withoutCartAvailability([{ ...item, quantity: 2, available_quantity: 1 }])[0]).toMatchObject({ quantity: 2, available: false, available_quantity: 0 })
    device.setItem('pokevault:cart-found:v1:legacy', JSON.stringify([key]))
    expect(readCartAvailabilityCounts(device, 'legacy')).toEqual({ [key]: true })
  })

  it('uses a stable guest scope within a session and handles unavailable browser storage', () => {
    const session = storage()
    expect(guestCartScope(session)).toBe(guestCartScope(session))
    expect(guestCartScope(storage())).not.toBe(guestCartScope(session))
    const blocked = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
    expect(readCartAvailability(blocked, 'admin:1', ['in-memory-mark'])).toEqual(['in-memory-mark'])
    expect(writeCartAvailability(blocked, 'admin:1', [])).toBe(false)
  })
})

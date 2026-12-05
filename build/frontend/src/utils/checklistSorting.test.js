import { describe, expect, it } from 'vitest'
import { normalizeCardSort, normalizeListSort, sortChecklistEntries, sortChecklistLists } from './checklistSorting'

describe('Binder and Deck sorting', () => {
  const lists = [
    { id: 1, name: 'Binder 10', created_at: '2026-03-01T12:00:00', owned_quantity: 1, required_quantity: 2, owned_value: 20 },
    { id: 2, name: 'Binder 2', created_at: '2026-04-01T12:00:00Z', owned_quantity: 1, required_quantity: 1, owned_value: 10 },
    { id: 3, name: 'Empty', created_at: null, owned_quantity: 0, required_quantity: 0, owned_value: 0 },
  ]
  const ids = items => items.map(item => item.id)

  it('sorts by actual creation date and keeps missing dates last in both directions', () => {
    expect(ids(sortChecklistLists(lists, 'created_desc'))).toEqual([2, 1, 3])
    expect(ids(sortChecklistLists(lists, 'created_asc'))).toEqual([1, 2, 3])
    expect(ids(lists)).toEqual([1, 2, 3])
    expect(ids(sortChecklistLists([{ id: 1 }, { id: 10 }, { id: 2 }], 'created_desc'))).toEqual([10, 2, 1])
  })

  it('sorts names naturally, progress by required copies, and values numerically', () => {
    expect(ids(sortChecklistLists(lists, 'name_asc'))).toEqual([2, 1, 3])
    expect(ids(sortChecklistLists(lists, 'name_desc'))).toEqual([3, 1, 2])
    expect(ids(sortChecklistLists(lists, 'progress_desc'))).toEqual([2, 1, 3])
    expect(ids(sortChecklistLists(lists, 'progress_asc'))).toEqual([3, 1, 2])
    expect(ids(sortChecklistLists(lists, 'value_desc'))).toEqual([1, 2, 3])
    expect(ids(sortChecklistLists(lists, 'value_asc'))).toEqual([3, 2, 1])
  })

  it('keeps trade binders first for every sort and sorts both groups independently', () => {
    const mixed = [...lists, { ...lists[0], id: 4, name: 'Zebra trade', is_trade_binder: true }, { ...lists[1], id: 5, name: 'Alpha trade', is_trade_binder: true }]
    expect(ids(sortChecklistLists(mixed, 'name_asc'))).toEqual([5, 4, 2, 1, 3])
    expect(ids(sortChecklistLists(mixed, 'name_desc'))).toEqual([4, 5, 3, 1, 2])
    for (const sort of ['created_desc', 'created_asc', 'progress_desc', 'progress_asc', 'value_desc', 'value_asc']) {
      const result = sortChecklistLists(mixed, sort)
      expect(result.slice(0, 2).every(item => item.is_trade_binder)).toBe(true)
      expect(ids(result.slice(2))).toEqual(ids(sortChecklistLists(lists, sort)))
      expect(ids(result.slice(0, 2))).toEqual(ids(sortChecklistLists(mixed.slice(3).map(item => ({ ...item, is_trade_binder: false })), sort)))
    }
    expect(ids(mixed)).toEqual([1, 2, 3, 4, 5])
  })

  const entry = (id, number, date, set = 'new', name = `Card ${id}`) => ({
    id, variant_key: 'normal', card: { id: `card-${id}`, number, name, set_id: set, set_ref: { release_date: date } },
  })
  const entries = [
    entry(1, '002', '2026-06-01'), entry(2, '010', '2026-06-01'),
    entry(3, '201', '2020-01-01', 'old'), entry(4, null, null, 'unknown'),
  ]

  it('orders releases before card numbers, with higher numbers newer inside the same set', () => {
    expect(ids(sortChecklistEntries(entries, 'release_desc'))).toEqual([2, 1, 3, 4])
    expect(ids(sortChecklistEntries(entries, 'release_asc'))).toEqual([3, 1, 2, 4])
    expect(ids(entries)).toEqual([1, 2, 3, 4])
  })

  it('offers natural card-number and name sorting with unknown numbers last', () => {
    expect(ids(sortChecklistEntries(entries, 'number_asc'))).toEqual([1, 2, 3, 4])
    expect(ids(sortChecklistEntries(entries, 'number_desc'))).toEqual([3, 2, 1, 4])
    expect(ids(sortChecklistEntries(entries, 'name_desc'))).toEqual([4, 3, 2, 1])
  })

  it('keeps variants of the same printing together and rejects invalid URL sort values', () => {
    const reverse = { ...entries[0], id: 5, variant_key: 'reverse holo' }
    expect(ids(sortChecklistEntries([...entries, reverse], 'release_desc'))).toEqual([2, 1, 5, 3, 4])
    expect(normalizeListSort('invalid')).toBe('created_desc')
    expect(normalizeCardSort('invalid')).toBe('release_desc')
    expect(normalizeCardSort(null, 'number_asc')).toBe('number_asc')
  })
})


describe('card price sorting', () => {
  it('sorts converted per-card quotes numerically, keeps unknowns last, and accepts URL values', () => {
    const rows = [
      { id: 1, card: { id: 'a' }, price: 999, price_quote: { amount: 2 } },
      { id: 2, card: { id: 'b' }, price: 1, price_quote: { amount: null } },
      { id: 3, card: { id: 'c' }, price: 0 },
    ]
    expect(sortChecklistEntries(rows, 'price_asc').map(row => row.id)).toEqual([3, 1, 2])
    expect(sortChecklistEntries(rows, 'price_desc').map(row => row.id)).toEqual([1, 3, 2])
    expect(normalizeCardSort('price_asc')).toBe('price_asc')
    expect(normalizeCardSort('price_desc')).toBe('price_desc')
  })
})

import { describe, expect, it } from 'vitest'
import { checklistOwnership, checklistShareUrl, hasTradeCopies, matchesChecklistStatus, normalizeChecklistStatus, tradeCopies } from './checklistFilters'

const missing = { owned_quantity: 0, required_quantity: 3 }
const partial = { owned_quantity: 1, required_quantity: 3, owned: false }
const complete = { owned_quantity: 3, required_quantity: 3 }

describe('checklist ownership and share links', () => {
  it('classifies ownership from the quantities in this list', () => {
    expect([missing, partial, complete].map(checklistOwnership)).toEqual(['missing', 'partial', 'owned'])
    expect(checklistOwnership({ ...missing, owned: true })).toBe('missing')
  })

  it('includes partial cards in both owned and missing filters without counting them twice in all', () => {
    const entries = [missing, partial, complete]
    expect(entries.filter(entry => matchesChecklistStatus(entry, 'owned'))).toEqual([partial, complete])
    expect(entries.filter(entry => matchesChecklistStatus(entry, 'missing'))).toEqual([missing, partial])
    expect(entries.filter(entry => matchesChecklistStatus(entry, 'all'))).toHaveLength(3)
  })

  it('defaults an unknown ownership filter to all', () => {
    expect(normalizeChecklistStatus('owned')).toBe('owned')
    expect(normalizeChecklistStatus('missing')).toBe('missing')
    expect(normalizeChecklistStatus('invalid')).toBe('all')
    expect(normalizeChecklistStatus(null)).toBe('all')
  })

  it('defaults collection views to Collection and keeps All variants an explicit choice', () => {
    for (const value of [null, undefined, '', 'invalid']) expect(normalizeChecklistStatus(value, { collection: true })).toBe('collection')
    expect(normalizeChecklistStatus('collection', { collection: true })).toBe('collection')
    expect(normalizeChecklistStatus('all', { collection: true })).toBe('all')
    expect(normalizeChecklistStatus('collection')).toBe('all')
  })

  it('offers only variants with multiple owned copies for trade, including partial targets', () => {
    const duplicates = { owned_quantity: 2, required_quantity: 4 }
    const entries = [missing, partial, complete, duplicates]
    expect(entries.filter(entry => matchesChecklistStatus(entry, 'for_trade'))).toEqual([complete, duplicates])
    expect(hasTradeCopies({ owned_quantity: '2' })).toBe(true)
    expect([0, 1, 2, 5].map(owned_quantity => tradeCopies({ owned_quantity }))).toEqual([0, 0, 1, 4])
    for (const quantity of [undefined, null, '', 0, 1, -1]) expect(hasTradeCopies({ owned_quantity: quantity })).toBe(false)
  })

  it('accepts the trade filter only in collection views', () => {
    expect(normalizeChecklistStatus('for_trade', { collection: true })).toBe('for_trade')
    expect(normalizeChecklistStatus('for_trade')).toBe('all')
    expect(normalizeChecklistStatus('for_trade', { collection: false })).toBe('all')
  })

  it('keeps hidden variants out of normal ownership filters and accepts their collection-only view', () => {
    const hidden = [{ ...missing, is_hidden: true }, { ...complete, is_hidden: true }]
    for (const status of ['collection', 'owned', 'missing', 'for_trade']) {
      expect(hidden.filter(entry => matchesChecklistStatus(entry, status))).toEqual([])
    }
    expect([...hidden, partial].filter(entry => matchesChecklistStatus(entry, 'collection'))).toEqual([partial])
    expect([...hidden, partial].filter(entry => matchesChecklistStatus(entry, 'all'))).toEqual([...hidden, partial])
    expect([...hidden, partial].filter(entry => matchesChecklistStatus(entry, 'hidden'))).toEqual(hidden)
    expect(normalizeChecklistStatus('hidden', { collection: true })).toBe('hidden')
    expect(normalizeChecklistStatus('hidden')).toBe('all')
  })

  it('preserves the hidden-card filter in collection shares without enabling it in binders', () => {
    expect(checklistShareUrl('https://cards.example/collection/set_en?lang=en&card_sort=number_desc', { status: 'hidden', search: 'Holo' }))
      .toBe('https://cards.example/collection/set_en?status=hidden&card_q=Holo&lang=en&card_sort=number_desc')
    expect(checklistShareUrl('https://cards.example/binders/1', { status: 'hidden' })).toBe('https://cards.example/binders/1')
  })

  it('shares All variants explicitly so reopening it cannot fall back to Collection', () => {
    expect(checklistShareUrl('https://cards.example/collection/set_en?lang=en&card_sort=number_desc', { status: 'all' }))
      .toBe('https://cards.example/collection/set_en?status=all&lang=en&card_sort=number_desc')
    expect(checklistShareUrl('https://cards.example/collection/set_en?status=all', { status: 'collection' }))
      .toBe('https://cards.example/collection/set_en')
    expect(checklistShareUrl('https://cards.example/collection/set_en')).toBe('https://cards.example/collection/set_en')
  })

  it('uses the current HTTPS domain and list path, preserving only the selected view', () => {
    const url = checklistShareUrl('https://cards.example/binders/12?q=set-search&extra=unused#preview', { status: 'owned', search: 'Pikachu & Zekrom' })
    expect(url).toBe('https://cards.example/binders/12?status=owned&card_q=Pikachu+%26+Zekrom')
  })

  it('retains collection language and works with local development addresses', () => {
    expect(checklistShareUrl('https://cards.example/collection/set_ja?lang=ja&status=owned', { status: 'missing' }))
      .toBe('https://cards.example/collection/set_ja?status=missing&lang=ja')
    expect(checklistShareUrl('http://localhost:8000/binders/12', {})).toBe('http://localhost:8000/binders/12')
  })

  it('preserves only supported card sorting in shared views', () => {
    expect(checklistShareUrl('https://cards.example/binders/12?card_sort=release_asc&sort=created_desc', { status: 'owned' }))
      .toBe('https://cards.example/binders/12?status=owned&card_sort=release_asc')
    expect(checklistShareUrl('https://cards.example/binders/12?card_sort=invalid')).toBe('https://cards.example/binders/12')
  })

  it('preserves collection ranges in shared links and drops them outside collections', () => {
    const query = '?min_price=0&max_price=50&min_number=001&max_number=050&token=secret'
    expect(checklistShareUrl('https://cards.example/collection/set_en' + query)).toBe('https://cards.example/collection/set_en?min_price=0&max_price=50&min_number=001&max_number=050')
    expect(checklistShareUrl('https://cards.example/binders/1' + query)).toBe('https://cards.example/binders/1')
  })

  it('shares the trade filter with collection language, search, and sorting, without enabling it for other lists', () => {
    expect(checklistShareUrl('https://cards.example/collection/set_ja?lang=ja&card_sort=number_desc&token=private', { status: 'for_trade', search: 'Reverse Holo' }))
      .toBe('https://cards.example/collection/set_ja?status=for_trade&card_q=Reverse+Holo&lang=ja&card_sort=number_desc')
    for (const path of ['/binders/12', '/decks/3', '/collection']) {
      expect(checklistShareUrl(`https://cards.example${path}`, { status: 'for_trade' })).toBe(`https://cards.example${path}`)
    }
  })
})

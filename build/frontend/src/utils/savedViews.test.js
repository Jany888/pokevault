import { describe, expect, it } from 'vitest'
import { hasMultipleIncludeFilters, lowestShopOfferPrice, normalizeSavedDefinition, SAVED_VIEW_SORT_OPTIONS } from './savedViews'

const source = values => ({ operation: 'source', source: { scope: 'catalogue', language: 'ja', ...values }, sort: 'price_asc' })
describe('saved view definitions', () => {
  it('normalizes localized price bounds and preserves language, filters and sort', () => {
    const result = normalizeSavedDefinition(source({ q: 'Vulpix', min_price: '1,25', max_price: '10.00' }))
    expect(result.source).toMatchObject({ q: 'Vulpix', language: 'ja', min_price: '1.25', max_price: '10' })
    expect(result.sort).toBe('price_asc')
  })
  it('keeps nested union/intersection semantics intact and does not mutate imports', () => {
    const imported = { operation: 'all', operands: [{ operation: 'any', operands: [source({ q: 'A' }), source({ q: 'B' })] }, source({ q: 'C' })] }
    const result = normalizeSavedDefinition(imported)
    expect(result.operation).toBe('all')
    expect(result.operands[0].operation).toBe('any')
    expect(imported.operands[1].source).not.toHaveProperty('min_price')
  })

  it('keeps printed number bounds only in collections and validates their order', () => {
    expect(normalizeSavedDefinition(source({ scope: 'collection', min_number: '001', max_number: '50' })).source).toMatchObject({ min_number: '001', max_number: '50' })
    expect(() => normalizeSavedDefinition(source({ min_number: '001' }))).toThrow(/official collection/)
    expect(() => normalizeSavedDefinition(source({ scope: 'collection', min_number: '50', max_number: '1' }))).toThrow()
  })

  it('keeps live Pokedex preferences as a language-specific source', () => {
    const definition = source({ scope: 'pokedex', language: 'ja', generation: 1, mode: 'forms', form_family: 'alola', status: 'missing_preferred' })
    expect(normalizeSavedDefinition(definition).source).toMatchObject(definition.source)
    expect(() => normalizeSavedDefinition(source({ scope: 'pokedex', language: 'all' }))).toThrow(/one language/)
  })
  it('rejects invalid bounds and oversized merges before changing saved filters', () => {
    for (const fields of [{ min_price: '-1' }, { min_price: 'NaN' }, { min_price: '11', max_price: '10' }, { max_price: '1.23456' }]) expect(() => normalizeSavedDefinition(source(fields))).toThrow()
    expect(() => normalizeSavedDefinition({ operation: 'any', operands: Array.from({ length: 21 }, () => source({})) })).toThrow(/20/)
  })

  it('normalizes and validates shop availability, conditions, price source, rarities, and multi-set/list picks', () => {
    expect(normalizeSavedDefinition(source({ shop_availability: 'any', shop_conditions: ['nm', 'MT'], price_source: 'shop' })).source).toMatchObject({
      shop_availability: 'any',
      shop_ids: [],
      shop_conditions: ['MT', 'NM'],
      price_source: 'shop',
    })
    expect(normalizeSavedDefinition(source({ shop_availability: 'all', shop_conditions: ['NM'], price_source: 'shop' })).source).toMatchObject({
      shop_conditions: [],
      price_source: 'market',
    })
    expect(normalizeSavedDefinition(source({ shop_availability: 'selected', shop_ids: [3, 1, 3] })).source).toMatchObject({ shop_availability: 'selected', shop_ids: [1, 3] })
    expect(() => normalizeSavedDefinition(source({ shop_availability: 'selected', shop_ids: [] }))).toThrow(/at least one shop/i)

    expect(normalizeSavedDefinition(source({ set_ids: ['s1', 's2'], rarities: ['Rare', 'Rare'] })).source).toMatchObject({
      set_id: null,
      set_ids: ['s1', 's2'],
      rarities: ['Rare'],
    })
    expect(normalizeSavedDefinition(source({ scope: 'list', list_ids: [2, 5] })).source).toMatchObject({
      list_id: null,
      list_ids: [2, 5],
    })
  })

  it('supports exclude filters, deduplicate toggle, and shop price summaries', () => {
    const multi = normalizeSavedDefinition({
      operation: 'any',
      deduplicate: false,
      operands: [source({ label: 'Filter A' }), source({ label: 'Filter B' }), source({ exclude: true, q: 'Promo' })],
      sort: 'release_desc',
    })
    expect(multi.deduplicate).toBe(false)
    expect(hasMultipleIncludeFilters(multi)).toBe(true)
    expect(() => normalizeSavedDefinition(source({ exclude: true }))).toThrow(/include filter/i)

    expect(lowestShopOfferPrice([])).toBeNull()
    expect(lowestShopOfferPrice([{ price: 12.5, currency: 'EUR' }, { price: 9.0, currency: 'EUR' }])).toEqual({
      amount: 9,
      currency: 'EUR',
      count: 2,
      multiple: true,
    })
  })

  it('validates muted filters, below-market flag, and exposes shop/deal sorts', () => {
    const withPaused = normalizeSavedDefinition({
      operation: 'any',
      deduplicate: false,
      operands: [source({ enabled: true, shop_availability: 'any', shop_below_market: true }), source({ enabled: false })],
      sort: 'best_deal',
    })
    expect(withPaused.operands[0].source.shop_below_market).toBe(true)
    expect(withPaused.operands[1].source.enabled).toBe(false)
    expect(hasMultipleIncludeFilters(withPaused)).toBe(false)
    expect(normalizeSavedDefinition(source({ shop_availability: 'all', shop_below_market: true })).source.shop_below_market).toBe(false)
    expect(() => normalizeSavedDefinition(source({ enabled: false }))).toThrow(/enabled include filter/i)

    const sortKeys = SAVED_VIEW_SORT_OPTIONS.map(([key]) => key)
    expect(sortKeys).toContain('shop_price_asc')
    expect(sortKeys).toContain('shop_price_desc')
    expect(sortKeys).toContain('best_deal')
  })
})

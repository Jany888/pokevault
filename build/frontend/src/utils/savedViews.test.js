import { describe, expect, it } from 'vitest'
import { normalizeSavedDefinition } from './savedViews'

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

  it('normalizes and validates shop availability filters', () => {
    expect(normalizeSavedDefinition(source({ shop_availability: 'any' })).source).toMatchObject({ shop_availability: 'any', shop_ids: [] })
    expect(normalizeSavedDefinition(source({ shop_availability: 'selected', shop_ids: [3, 1, 3] })).source).toMatchObject({ shop_availability: 'selected', shop_ids: [1, 3] })
    expect(() => normalizeSavedDefinition(source({ shop_availability: 'selected', shop_ids: [] }))).toThrow(/at least one shop/i)
  })
})

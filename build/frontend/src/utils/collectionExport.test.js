import { describe, expect, it } from 'vitest'
import { buildCollectionExport, collectionExportEntries } from './collectionExport'

const collection = { set_id: 'set_en', name: 'Official Set' }
const card = { id: 'card_en', name: 'Ninetales', number: '008', lang: 'en', rarity: 'Rare', supertype: 'Pokemon', types: ['Fire'], hp: 80, artist: 'Artist',
  set_ref: { id: 'set_en', name: 'Official Set', release_date: '2026-11-21' }, images_small: 'https://images.test/a.jpg', images_large: 'https://images.test/b.jpg', image_override_url: 'private-photo.jpg' }
const row = (key, owned, extra = {}) => ({ card, variant_key: key, variant: key, required_quantity: 1, owned_quantity: owned, price: 4, currency: 'EUR', ...extra })
const entries = [row('normal', 0), row('reverse holo', 3), row('holo', 1), row('special', 4, { is_hidden: true })]
const exportedAt = new Date('2026-12-02T12:00:00Z')
const make = extra => buildCollectionExport({ collection, entries, exportedAt, format: 'json', ...extra })

describe('Collection exports', () => {
  it.each([
    ['collection', ['holo', 'normal', 'reverse holo']], ['missing', ['normal']],
    ['owned', ['holo', 'reverse holo']], ['for_trade', ['reverse holo']],
    ['hidden', ['special']], ['all', ['holo', 'normal', 'reverse holo', 'special']],
  ])('exports the exact %s scope without leaking hidden variants', (scope, expected) => {
    expect(collectionExportEntries(entries, [], scope, 'number_asc').map(entry => entry.variant_key)).toEqual(expected)
  })

  it('exports the current filtered order, including hidden cards only if that view includes them', () => {
    const subset = [entries[3], entries[1]]
    const result = JSON.parse(make({ currentEntries: subset }).content)
    expect(result.cards.map(card => card.variant_key)).toEqual(['special', 'reverse holo'])
    expect(result.count).toBe(2)
    expect(result.scope).toBe('current')
    expect(result.collection).toEqual({ id: 'set_en', name: 'Official Set' })
    expect(entries[0].variant_key).toBe('normal')
  })

  it('includes exact quantities and card metadata but no artwork or arbitrary nested payloads', () => {
    const original = row('reverse holo', 5, { image_url: 'variant-art.jpg', variant_details: { image: 'art.jpg' }, availability: [{ secret: 'private list' }],
      price_quote: { amount: 1500, currency: 'JPY', eur_quote: { amount: 9 }, price_provider: 'TCGCollector', fallback_language: 'en', source_url: 'image-or-source-url' } })
    const result = JSON.parse(make({ entries: [original] }).content)
    expect(result.cards[0]).toMatchObject({ card_id: 'card_en', number: '008', language: 'en', set_release_date: '2026-11-21', variant_key: 'reverse holo',
      required_quantity: 1, owned_quantity: 5, missing_quantity: 0, trade_quantity: 4, ownership: 'owned', is_hidden: false,
      currency: 'JPY', unit_price: 1500, eur_unit_price: 9, price_source: 'TCGCollector', price_fallback_language: 'en' })
    expect(result.cards[0].types).toEqual(['Fire'])
    expect(make({ entries: [original] }).content).not.toMatch(/image|photo|availability|secret|https:/i)
    expect(original.owned_quantity).toBe(5)
  })

  it('keeps missing and hidden quantities consistent with the collection and preserves unknown prices', () => {
    const rows = JSON.parse(make({ entries: [row('normal', 0, { price: null }), row('holo', 0, { is_hidden: true })] }).content).cards
    expect(rows[0]).toMatchObject({ missing_quantity: 1, trade_quantity: 0, ownership: 'missing', unit_price: null, eur_unit_price: null })
    expect(rows[1]).toMatchObject({ missing_quantity: 0, is_hidden: true })
    expect(JSON.parse(make({ entries: [] }).content).cards).toEqual([])
  })

  it('creates UTF-8 spreadsheet CSV with quotes, newlines, Japanese text and formula protection', () => {
    const exported = make({ entries: [row('Reverse, "Holo"', 3, { card: { ...card, name: 'ピカチュウ, "Test"\nSecond line', artist: '  =HYPERLINK("bad")' } })], format: 'csv' })
    expect(exported.content.charCodeAt(0)).toBe(0xfeff)
    expect(exported.content).toContain('"ピカチュウ, ""Test""\nSecond line"')
    expect(exported.content).toContain('"Reverse, ""Holo"""')
    expect(exported.content).toContain('"\'  =HYPERLINK(""bad"")"')
    expect(exported.content).toContain('"008"')
    expect(exported.content).not.toMatch(/images\.test|private-photo|images_small|images_large/)
    expect(exported.mimeType).toBe('text/csv;charset=utf-8')
    expect(exported.filename).toBe('pokevault-Official Set-current-2026-12-02.csv')
  })

  it('keeps literal JSON text and sorts other scopes with the selected card order', () => {
    const result = JSON.parse(make({ scope: 'collection', sort: 'number_desc', entries: [row('normal', 0), row('normal', 1, { card: { ...card, id: 'other', number: '015', name: '=literal' } })] }).content)
    expect(result.cards.map(card => card.number)).toEqual(['015', '008'])
    expect(result.cards[0].name).toBe('=literal')
  })

  it('uses safe filenames and rejects unsupported formats and scopes', () => {
    expect(make({ collection: { name: '../../日本語: Set?' }, scope: 'owned' }).filename).toBe('pokevault--..-日本語- Set--owned-2026-12-02.json')
    expect(() => make({ format: 'html' })).toThrow('Choose CSV or JSON')
    expect(() => make({ scope: 'private' })).toThrow('Choose an export scope')
  })
})

import { describe, expect, it } from 'vitest'
import { countMissingProxyArtwork, entryHasProxyArtwork, mirroredBackSlot, pokedexProxyEntries, proxyEmptyLastPageSlots, proxyFilename, proxyLabels, proxyLayout, proxyPreviewPage, proxySelection } from './proxyCards'

const entries = [
  { id: 1, card: { id: 'card_en', name: 'Buneary', number: '83', lang: 'en', set_ref: { name: 'Phantasmal Flames', printed_total: 94 } }, variant: 'Normal', required_quantity: 2, owned_quantity: 2 },
  { id: 2, card: { id: 'card_en' }, variant: 'Reverse Holo', required_quantity: 3, owned_quantity: 1 },
  { id: 3, card: { id: 'other_ja' }, variant: 'Custom', required_quantity: 1, owned_quantity: 0 },
]

describe('printable checklist proxies', () => {
  it('prints exactly one proxy per matching variant and never repeats multiple copies', () => {
    const result = proxySelection(entries, entries)
    expect(result.count).toBe(2)
    expect(result.groups.map(({ entry, copies }) => [entry.id, copies])).toEqual([[2, 1], [3, 1]])
    expect(entries.map(entry => entry.owned_quantity)).toEqual([2, 1, 0])
  })

  it('supports all/owned/missing selections with one proxy per unique variant', () => {
    expect(proxySelection(entries, [], 'all').count).toBe(3)
    expect(proxySelection(entries, [], 'owned').count).toBe(2)
    expect(proxySelection(entries, [], 'owned').groups.map(group => group.entry.id)).toEqual([1, 2])
    expect(proxySelection(entries, [], 'missing').count).toBe(2)
    expect(proxySelection([], []).count).toBe(0)
  })

  it('excludes multiple owned copies and deduplicates identical card variants', () => {
    const duplicate = { ...entries[0], required_quantity: 1, owned_quantity: 3 }
    const sameVariantTwice = { ...entries[0], id: 99, required_quantity: 2, owned_quantity: 2 }
    const missing = { ...entries[2], required_quantity: 4, owned_quantity: 0 }
    const collection = [duplicate, sameVariantTwice, missing]
    expect(proxySelection(collection, [], 'owned').count).toBe(1)
    expect(proxySelection(collection, [], 'all').count).toBe(2)
    expect(proxySelection(collection, collection, 'view').count).toBe(2)
    expect(proxySelection(collection, [], 'missing').groups.map(group => [group.entry.id, group.copies])).toEqual([[missing.id, 1]])
  })

  it('omits hidden collection variants except when explicitly printing their current filtered view', () => {
    const hidden = { ...entries[0], is_hidden: true }
    const rows = [hidden, entries[2]]
    expect(proxySelection(rows, [], 'all').count).toBe(1)
    expect(proxySelection(rows, [], 'owned').count).toBe(0)
    expect(proxySelection(rows, [], 'missing').count).toBe(1)
    expect(proxySelection(rows, [hidden], 'view').groups.map(group => group.entry.id)).toEqual([hidden.id])
  })

  it('uses the supplied filtered order without adding hidden entries or multiplying copies', () => {
    const result = proxySelection(entries, [entries[2], entries[1]], 'view')
    expect(result.groups.map(group => [group.entry.id, group.copies])).toEqual([[3, 1], [2, 1]])
    expect(proxySelection(entries, [], 'view').count).toBe(0)
  })

  it('preserves the templates’ numbers, set, language, and custom variant labels', () => {
    expect(proxyLabels(entries[0])).toMatchObject({ name: 'Buneary', set: 'Phantasmal Flames', number: '#083/094', variant: 'Normal', language: 'EN' })
    expect(proxyLabels({ card: { number: 'DP06' } }).number).toBe('#DP06')
    expect(proxyLabels({ card: { number: '001/094' } }).number).toBe('#001/094')
    expect(proxyLabels({ card: { number: null } }).number).toBe('Number unknown')
    expect(proxyLabels({ card: { number: 0 } }).number).toBe('#000')
    expect(proxyLabels({ card: { name: 'ミミロル', lang: 'ja' }, variant: 'My corrected pattern' })).toMatchObject({ name: 'ミミロル', language: 'JA', variant: 'My corrected pattern' })
  })

  it('uses large corrected artwork and preserves its exact variant and revision', () => {
    expect(proxyLabels({ ...entries[0], image_url: '/api/images/card/card_en/small?variant_id=2&v=revision' }).imageUrl)
      .toBe('/api/images/card/card_en/large?variant_id=2&v=revision')
    expect(proxyLabels(entries[0]).imageUrl).toBe('/api/images/card/card_en/large')
  })

  it.each(['a4', 'letter'])('centers nine original-size or standard-size cards on %s with optional crop gutter', paper => {
    for (const size of ['template', 'standard']) {
      const layout = proxyLayout(paper, size)
      expect(layout.perPage).toBe(9)
      expect(layout.columns).toBe(3)
      expect(layout.rows).toBe(3)
      expect(layout.gutter).toBe(0)
      expect(layout.offsetX).toBeGreaterThan(0)
      expect(layout.offsetY).toBeGreaterThan(0)
      expect(layout.width).toBe(size === 'standard' ? 63 : 65)
      expect(layout.height).toBe(size === 'standard' ? 88 : 90)

      const cropLayout = proxyLayout(paper, size, { cutGuides: 'crop', spacing: true })
      expect(cropLayout.cutGuides).toBe('crop')
      expect(cropLayout.gutter).toBeGreaterThan(0)
      expect(cropLayout.offsetX).toBeGreaterThan(0)
      expect(cropLayout.offsetY).toBeGreaterThan(0)

      const cropNoSpace = proxyLayout(paper, size, { cutGuides: 'crop', spacing: false })
      expect(cropNoSpace.cutGuides).toBe('crop')
      expect(cropNoSpace.gutter).toBe(0)

      const dashedWithSpace = proxyLayout(paper, size, { cutGuides: 'dashed', spacing: true })
      expect(dashedWithSpace.cutGuides).toBe('dashed')
      expect(dashedWithSpace.gutter).toBeGreaterThan(0)
    }
  })

  it('mirrors front-page slots horizontally for double-sided back pages', () => {
    expect(mirroredBackSlot(0, 3)).toEqual({ row: 0, col: 2 })
    expect(mirroredBackSlot(1, 3)).toEqual({ row: 0, col: 1 })
    expect(mirroredBackSlot(2, 3)).toEqual({ row: 0, col: 0 })
    expect(mirroredBackSlot(3, 3)).toEqual({ row: 1, col: 2 })
    expect(mirroredBackSlot(8, 3)).toEqual({ row: 2, col: 0 })
  })

  it('creates safe download names without paths or control characters', () => {
    expect(proxyFilename('../../Buneary / deck\n')).toBe('Buneary-deck-proxies.pdf')
    expect(proxyFilename('Pokémon')).toBe('Pokemon-proxies.pdf')
    expect(proxyFilename('')).toBe('cards-proxies.pdf')
  })

  it('previews every printed copy across page boundaries in export order', () => {
    const selection = { groups: [{ entry: entries[0], copies: 8 }, { entry: entries[1], copies: 3 }], count: 11 }
    expect(proxyPreviewPage(selection, 0, 9).map(item => item.entry.id)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 2])
    expect(proxyPreviewPage(selection, 1, 9).map(item => [item.entry.id, item.index])).toEqual([[2, 9], [2, 10]])
    expect(proxyPreviewPage(selection, 2, 9)).toEqual([])
  })

  it('requires one generation and keeps Pokédex ownership, language, and preferred artwork separate', () => {
    const rows = [
      { entry_id: '1', name_en: 'Bulbasaur', dex_id: 1, display_number: '#001', generation: 1, language: 'en', owned: true, artwork_url: '/art/1.png', preferred_card: entries[0].card },
      { entry_id: '94', name_en: 'Gengar', dex_id: 94, generation: 1, language: 'en', owned: false, artwork_url: '/art/94.png', preferred_card: { ...entries[0].card, lang: 'ja' } },
      { entry_id: '152', name_en: 'Chikorita', dex_id: 152, generation: 2, language: 'en', owned: false },
      { entry_id: '25', name_en: 'Pikachu', dex_id: 25, generation: 1, language: 'ja', owned: false },
    ]
    expect(pokedexProxyEntries(rows, 'en', null)).toEqual([])
    const result = pokedexProxyEntries(rows, 'en', 1)
    expect(result).toHaveLength(2)
    expect(proxySelection(result, [], 'owned', 'one').groups[0].entry.id).toBe('pokedex:en:1')
    expect(proxySelection(result, [], 'missing', 'one').groups[0].entry.id).toBe('pokedex:en:94')
    expect(proxyLabels(result[0])).toMatchObject({ name: 'Bulbasaur', number: '#001', imageUrl: '/api/images/card/card_en/large' })
    expect(proxyLabels(result[1]).imageUrl).toBe(null)
    expect(result[1].placeholder_image_url).toBe('/art/94.png')
    expect(proxySelection(result, [], 'all', 'one').count).toBe(2)
  })

  it('computes empty slots remaining on the last page accurately', () => {
    expect(proxyEmptyLastPageSlots(0, 9)).toBe(0)
    expect(proxyEmptyLastPageSlots(9, 9)).toBe(0)
    expect(proxyEmptyLastPageSlots(10, 9)).toBe(8)
    expect(proxyEmptyLastPageSlots(14, 9)).toBe(4)
    expect(proxyEmptyLastPageSlots(18, 9)).toBe(0)
  })

  it('detects missing artwork entries and counts affected copies before PDF export', () => {
    const withCatalog = { card: { id: 'c1', images_large: 'https://img/1.png' } }
    const withVariantUrl = { card: { id: 'c2' }, image_url: '/api/images/card/c2/small?variant_id=5' }
    const withPlaceholder = { card: { name: 'Gengar' }, placeholder_image_url: '/art/94.png' }
    const missing = { card: { id: 'c3', name: 'No Scan' } }

    expect(entryHasProxyArtwork(withCatalog)).toBe(true)
    expect(entryHasProxyArtwork(withVariantUrl)).toBe(true)
    expect(entryHasProxyArtwork(withPlaceholder)).toBe(true)
    expect(entryHasProxyArtwork(missing)).toBe(false)

    expect(countMissingProxyArtwork({
      groups: [
        { entry: withCatalog, copies: 2 },
        { entry: withVariantUrl, copies: 1 },
        { entry: missing, copies: 3 },
      ],
      count: 6,
    })).toEqual({ entries: 1, copies: 3 })
  })
})

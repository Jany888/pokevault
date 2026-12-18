import { describe, expect, it } from 'vitest'
import { proxyLabels } from './proxyCards'
import {
  DEFAULT_PROXY_SETTINGS,
  PROXY_DRAFT_STORAGE_KEY,
  PROXY_SETTINGS_STORAGE_KEY,
  addProxyItems,
  buildProxySelection,
  filterProxyQueue,
  formatProxyDecklist,
  loadProxyDraft,
  loadProxySettings,
  proxyQueueFacets,
  removeProxyItem,
  saveProxyDraft,
  saveProxySettings,
  setProxyItemCopies,
  setProxyItemsExcluded,
  sortProxyQueue,
  toggleProxyItemExcluded,
} from './proxyBuilder'

const sampleCards = [
  {
    card_id: 'sv03-025',
    variant_key: 'normal',
    variant: 'Normal',
    copies: 1,
    card: {
      id: 'sv03-025',
      name: 'Pikachu',
      number: '025',
      set_id: 'sv03',
      set_ref: { id: 'sv03', name: 'Obsidian Flames', printed_total: 197 },
      rarity: 'Common',
      lang: 'en',
    },
  },
  {
    card_id: 'sv03-125',
    variant_key: 'holo',
    variant: 'Holo',
    copies: 2,
    card: {
      id: 'sv03-125',
      name: 'Charizard ex',
      number: '125',
      set_id: 'sv03',
      set_ref: { id: 'sv03', name: 'Obsidian Flames', printed_total: 197 },
      rarity: 'Double Rare',
      lang: 'en',
    },
  },
  {
    card_id: 'sv02-185',
    variant_key: 'reverse',
    variant: 'Reverse Holo',
    copies: 4,
    card: {
      id: 'sv02-185',
      name: 'Iono',
      number: '185',
      set_id: 'sv02',
      set_ref: { id: 'sv02', name: 'Paldea Evolved', printed_total: 193 },
      rarity: 'Uncommon',
      lang: 'en',
    },
  },
]

describe('proxyBuilder helpers', () => {
  it('adds normalized items, deduplicates by card+variant, and optionally increments copies', () => {
    const first = addProxyItems([], sampleCards)
    expect(first.added).toBe(3)
    expect(first.updated).toBe(0)
    expect(first.items).toHaveLength(3)

    // Re-adding without incrementExisting keeps copies unchanged
    const dup = addProxyItems(first.items, [sampleCards[0]])
    expect(dup.added).toBe(0)
    expect(dup.updated).toBe(0)
    expect(dup.items[0].copies).toBe(1)

    // Re-adding with incrementExisting sums copies (clamped at 99)
    const inc = addProxyItems(first.items, [{ ...sampleCards[0], copies: 3 }], { incrementExisting: true })
    expect(inc.added).toBe(0)
    expect(inc.updated).toBe(1)
    expect(inc.items[0].copies).toBe(4)

    const clamped = addProxyItems(inc.items, [{ ...sampleCards[0], copies: 99 }], { incrementExisting: true })
    expect(clamped.items[0].copies).toBe(99)
  })

  it('re-includes a previously excluded card when explicitly re-added', () => {
    const { items } = addProxyItems([], [sampleCards[0]])
    const excluded = toggleProxyItemExcluded(items, items[0].key)
    expect(excluded[0].excluded).toBe(true)

    const readded = addProxyItems(excluded, [sampleCards[0]])
    expect(readded.updated).toBe(1)
    expect(readded.items[0].excluded).toBe(false)
  })

  it('updates copies, bulk exclude/include, and removes items', () => {
    let queue = addProxyItems([], sampleCards).items
    queue = setProxyItemCopies(queue, 'sv03-025::normal', 5)
    expect(queue.find(i => i.key === 'sv03-025::normal').copies).toBe(5)

    queue = setProxyItemCopies(queue, 'sv03-025::normal', 0)
    expect(queue.find(i => i.key === 'sv03-025::normal').copies).toBe(1)

    queue = setProxyItemsExcluded(queue, ['sv03-025::normal', 'sv03-125::holo'], true)
    expect(queue.filter(i => i.excluded)).toHaveLength(2)

    queue = removeProxyItem(queue, 'sv03-125::holo')
    expect(queue).toHaveLength(2)
  })

  it('computes facets and filters by search, set, rarity, variant, and status', () => {
    let queue = addProxyItems([], sampleCards).items
    queue = toggleProxyItemExcluded(queue, 'sv02-185::reverse')

    const facets = proxyQueueFacets(queue)
    expect(facets.sets).toEqual(['Obsidian Flames', 'Paldea Evolved'])
    expect(facets.rarities).toEqual(['Common', 'Double Rare', 'Uncommon'])
    expect(facets.variants).toEqual(['Holo', 'Normal', 'Reverse Holo'])

    expect(filterProxyQueue(queue, { status: 'included' })).toHaveLength(2)
    expect(filterProxyQueue(queue, { status: 'excluded' })).toHaveLength(1)
    expect(filterProxyQueue(queue, { setName: 'Paldea Evolved' })).toHaveLength(1)
    expect(filterProxyQueue(queue, { rarity: 'Double Rare' })).toHaveLength(1)
    expect(filterProxyQueue(queue, { variant: 'Normal' })).toHaveLength(1)
    expect(filterProxyQueue(queue, { q: 'charizard' }).map(i => i.card_id)).toEqual(['sv03-125'])
  })

  it('builds a printable proxy selection skipping excluded items and summing copies', () => {
    let queue = addProxyItems([], sampleCards).items
    queue = toggleProxyItemExcluded(queue, 'sv03-125::holo')

    const selection = buildProxySelection(queue)
    expect(selection.groups).toHaveLength(2)
    expect(selection.groups.map(g => [g.entry.card_id, g.copies])).toEqual([
      ['sv03-025', 1],
      ['sv02-185', 4],
    ])
    expect(selection.count).toBe(5)
  })

  it('persists and reloads drafts from storage safely', () => {
    const store = new Map()
    const storage = {
      getItem: key => (store.has(key) ? store.get(key) : null),
      setItem: (key, val) => store.set(key, val),
    }

    const { items } = addProxyItems([], sampleCards)
    saveProxyDraft(items, storage)
    expect(store.has(PROXY_DRAFT_STORAGE_KEY)).toBe(true)

    const loaded = loadProxyDraft(storage)
    expect(loaded).toHaveLength(3)
    expect(loaded[1].copies).toBe(2)

    // Corrupted JSON falls back cleanly
    store.set(PROXY_DRAFT_STORAGE_KEY, '{bad json')
    expect(loadProxyDraft(storage)).toEqual([])
  })

  it('formats PTCGL decklists with optional variant tags and commented excluded cards', () => {
    let queue = addProxyItems([], sampleCards).items
    queue = toggleProxyItemExcluded(queue, 'sv03-125::holo')

    const withVariants = formatProxyDecklist(queue, { title: 'My Proxies', includeVariants: true, includeExcluded: false })
    expect(withVariants).toContain('# My Proxies (5 cards)')
    expect(withVariants).toContain('1 Pikachu OBF 025 [Normal]')
    expect(withVariants).toContain('4 Iono PAL 185 [Reverse Holo]')
    expect(withVariants).not.toContain('Charizard ex')

    const plainWithExcluded = formatProxyDecklist(queue, { includeVariants: false, includeExcluded: true })
    expect(plainWithExcluded).toContain('1 Pikachu OBF 025')
    expect(plainWithExcluded).not.toContain('[Normal]')
    expect(plainWithExcluded).toContain('# 2 Charizard ex OBF 125')
  })

  it('preserves variant-specific image_url and variant_id through selection and proxyLabels', () => {
    const revCard = {
      ...sampleCards[2],
      variant_id: 42,
      image_url: '/api/images/card/sv02-185/small?v=20261218&variant_id=42',
    }
    const { items } = addProxyItems([], [revCard])
    expect(items[0].variant_id).toBe(42)
    expect(items[0].image_url).toBe('/api/images/card/sv02-185/small?v=20261218&variant_id=42')

    const selection = buildProxySelection(items)
    expect(selection.groups[0].entry.image_url).toBe('/api/images/card/sv02-185/small?v=20261218&variant_id=42')
    expect(proxyLabels(selection.groups[0].entry).imageUrl).toBe('/api/images/card/sv02-185/large?v=20261218&variant_id=42')
  })

  it('sorts proxy queue consistently for display and PDF print order', () => {
    const { items } = addProxyItems([], sampleCards)
    expect(sortProxyQueue(items, 'added').map(i => i.card_id)).toEqual(['sv03-025', 'sv03-125', 'sv02-185'])
    expect(sortProxyQueue(items, 'name_asc').map(i => i.card.name)).toEqual(['Charizard ex', 'Iono', 'Pikachu'])
    expect(sortProxyQueue(items, 'name_desc').map(i => i.card.name)).toEqual(['Pikachu', 'Iono', 'Charizard ex'])
    expect(sortProxyQueue(items, 'set_number').map(i => i.card_id)).toEqual(['sv03-025', 'sv03-125', 'sv02-185'])
    expect(sortProxyQueue(items, 'copies_desc').map(i => i.card_id)).toEqual(['sv02-185', 'sv03-125', 'sv03-025'])
    expect(sortProxyQueue(items, 'rarity').map(i => i.card.rarity)).toEqual(['Common', 'Double Rare', 'Uncommon'])
  })

  it('persists and validates print settings in storage safely', () => {
    const store = new Map()
    const storage = {
      getItem: key => (store.has(key) ? store.get(key) : null),
      setItem: (key, val) => store.set(key, val),
    }

    expect(loadProxySettings(storage)).toEqual(DEFAULT_PROXY_SETTINGS)

    saveProxySettings({
      ...DEFAULT_PROXY_SETTINGS,
      paper: 'letter',
      size: 'standard',
      cutGuides: 'crop',
      tone: 'grayscale',
      includeBacks: true,
    }, storage)
    expect(store.has(PROXY_SETTINGS_STORAGE_KEY)).toBe(true)
    expect(loadProxySettings(storage)).toMatchObject({
      paper: 'letter',
      size: 'standard',
      cutGuides: 'crop',
      tone: 'grayscale',
      includeBacks: true,
    })

    // Invalid values fall back to safe defaults
    store.set(PROXY_SETTINGS_STORAGE_KEY, JSON.stringify({ paper: 'bogus', spacing: 'nope' }))
    expect(loadProxySettings(storage)).toEqual(DEFAULT_PROXY_SETTINGS)
  })
})

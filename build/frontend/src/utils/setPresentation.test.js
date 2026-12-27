import { describe, expect, it } from 'vitest'
import { collectionSeriesPriority, formatSetReleaseDate, groupCollectionsBySeries, sortCollectionsLikeTcgCollector } from './setPresentation'

describe('formatSetReleaseDate', () => {
  it('formats months in the app language without changing the regional date', () => {
    expect(formatSetReleaseDate('2026-07-01', 'en')).toBe('Jul 2026')
    expect(formatSetReleaseDate('2026-07-01', 'de')).toBe('Juli 2026')
    expect(formatSetReleaseDate('2026-07-01', 'fr')).toBe('juil. 2026')
  })
  it('keeps the release month in time zones behind UTC', () => {
    const before = process.env.TZ
    process.env.TZ = 'America/Los_Angeles'
    try { expect(formatSetReleaseDate('2026-07-01', 'en')).toBe('Jul 2026') }
    finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })
  it('preserves unknown and invalid provider dates and handles missing dates', () => {
    expect(formatSetReleaseDate(null, 'en')).toBe('')
    expect(formatSetReleaseDate('', 'en')).toBe('')
    expect(formatSetReleaseDate('unknown', 'en')).toBe('unknown')
    expect(formatSetReleaseDate('2026-02-30', 'en')).toBe('2026-02-30')
  })
  it('uses English when a locale is absent or malformed', () => {
    expect(formatSetReleaseDate('2026-07-01')).toBe('Jul 2026')
    expect(formatSetReleaseDate('2026-07-01', 'not_a_locale')).toBe('Jul 2026')
  })
})

describe('TCGCollector collection ordering', () => {
  const sampleSets = [
    { id: 'mc26', name: "McDonald's Collection 2026", series: "McDonald's Series", release_date: '2026-11-03' },
    { id: 'wc26', name: 'WC Deck 2026', series: 'World Championships Decks', release_date: '2026-10-15' },
    { id: 'play9', name: 'Play! Pokémon Prize Pack Series Nine', series: 'Play! Pokémon Series', release_date: '2026-07-01' },
    { id: 'mega2', name: 'Delta Reign', series: 'Mega Evolution Series', release_date: '2026-11-06' },
    { id: 'sv8', name: 'Surging Sparks', series: 'Scarlet & Violet Series', release_date: '2024-11-08' },
    { id: 'swsh12', name: 'Crown Zenith', series: 'Sword & Shield Series', release_date: '2023-01-20' },
  ]

  it('assigns mainline series highest priority and pushes Play! Pokémon, McDonald\'s, and WC Decks to the bottom', () => {
    expect(collectionSeriesPriority('Mega Evolution Series')).toBe(0)
    expect(collectionSeriesPriority('Scarlet & Violet Series')).toBe(0)
    expect(collectionSeriesPriority('Play! Pokémon Series')).toBe(1)
    expect(collectionSeriesPriority("McDonald's Series")).toBe(3)
    expect(collectionSeriesPriority('World Championships Decks')).toBe(4)
  })

  it('sorts flat sets newest-to-oldest with side series pushed to the bottom', () => {
    const ordered = sortCollectionsLikeTcgCollector(sampleSets, 'release_desc').map(item => item.id)
    expect(ordered).toEqual(['mega2', 'sv8', 'swsh12', 'play9', 'mc26', 'wc26'])
  })

  it('sorts oldest-to-newest for mainline while keeping side series at the bottom', () => {
    const ordered = sortCollectionsLikeTcgCollector(sampleSets, 'release_asc').map(item => item.id)
    expect(ordered).toEqual(['swsh12', 'sv8', 'mega2', 'play9', 'mc26', 'wc26'])
  })

  it('groups series in TCGCollector order with mainline eras first and McDonald\'s + WC Decks at the bottom', () => {
    const groups = groupCollectionsBySeries(sampleSets, 'release_desc').map(group => group.name)
    expect(groups).toEqual([
      'Mega Evolution Series',
      'Scarlet & Violet Series',
      'Sword & Shield Series',
      'Play! Pokémon Series',
      "McDonald's Series",
      'World Championships Decks',
    ])
  })
})

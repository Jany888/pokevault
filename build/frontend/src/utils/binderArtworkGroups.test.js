import { describe, expect, it } from 'vitest'
import {
  extractArtworkGroups,
  filterArtworks,
  groupArtworksForSelect,
  normalizeArtworkGroup,
} from './binderArtworkGroups'

describe('binderArtworkGroups', () => {
  const sample = [
    { id: '1', name: 'Kanto Cover', group: 'Covers' },
    { id: '2', name: 'Johto Spread', group: 'Spreads' },
    { id: '3', name: 'Charizard Cover', group: '  Covers  ' },
    { id: '4', name: 'Loose Art', group: null },
    { id: '5', name: 'Blank Group', group: '   ' },
  ]

  it('normalizes group values', () => {
    expect(normalizeArtworkGroup('  Covers  ')).toBe('Covers')
    expect(normalizeArtworkGroup('   ')).toBeNull()
    expect(normalizeArtworkGroup(null)).toBeNull()
  })

  it('extracts sorted unique non-empty groups', () => {
    expect(extractArtworkGroups(sample)).toEqual(['Covers', 'Spreads'])
  })

  it('groups artworks for select optgroups', () => {
    const result = groupArtworksForSelect(sample)
    expect(result.grouped.map(g => g.group)).toEqual(['Covers', 'Spreads'])
    expect(result.grouped[0].items.map(i => i.id)).toEqual(['1', '3'])
    expect(result.ungrouped.map(i => i.id)).toEqual(['4', '5'])
  })

  it('filters by group and search query', () => {
    expect(filterArtworks(sample, { group: 'Covers' }).map(i => i.id)).toEqual(['1', '3'])
    expect(filterArtworks(sample, { group: 'ungrouped' }).map(i => i.id)).toEqual(['4', '5'])
    expect(filterArtworks(sample, { group: 'all', query: 'spread' }).map(i => i.id)).toEqual(['2'])
    expect(filterArtworks(sample, { group: 'Covers', query: 'char' }).map(i => i.id)).toEqual(['3'])
  })
})

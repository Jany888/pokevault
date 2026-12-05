import { describe, expect, it } from 'vitest'
import { cardReleaseDate, compareCardRelease, formatReleaseDate, normalizeReleaseDate } from './releaseDates'

const card = (id, set, date, number) => ({ id, set_id: set, lang: 'ja', number, set_ref: { release_date: date } })

describe('set release order', () => {
  const rows = [card('old', 'old', '2020-01-01', '250'), card('new2', 'new', '2026-10-01', '002'),
    card('new10', 'new', '2026-10-01', '10'), card('new100', 'new', '2026-10-01', '100'),
    card('unknown', 'unknown', null, '999')]

  it('sorts newer sets first, then higher card numbers within one set', () => {
    expect([...rows].sort(compareCardRelease).map(row => row.id)).toEqual(['new100', 'new10', 'new2', 'old', 'unknown'])
  })

  it('offers oldest first and always keeps undated sets last', () => {
    expect([...rows].sort((a, b) => compareCardRelease(a, b, 'asc')).map(row => row.id)).toEqual(['old', 'new2', 'new10', 'new100', 'unknown'])
  })

  it('handles numeric prefixes and keeps missing card numbers last in either order', () => {
    const rows = [card('none', 's', '2026-01-01', null), card('tg2', 's', '2026-01-01', 'TG02'), card('tg10', 's', '2026-01-01', 'TG10')]
    expect([...rows].sort(compareCardRelease).map(row => row.id)).toEqual(['tg10', 'tg2', 'none'])
    expect([...rows].sort((a, b) => compareCardRelease(a, b, 'asc')).at(-1).id).toBe('none')
  })

  it('uses the selected languages set metadata and does not treat another sets high number as a newer release', () => {
    expect(compareCardRelease(card('a', 'a', '2020-01-01', '999'), card('b', 'b', '2026-01-01', '001'))).toBeGreaterThan(0)
    expect(cardReleaseDate({ set_release_date: '2026-02-03' })).toBe('2026-02-03')
  })

  it('validates dates and formats without timezone shifts', () => {
    expect(normalizeReleaseDate('2026-02-30')).toBeNull()
    expect(normalizeReleaseDate(' ')).toBeNull()
    expect(normalizeReleaseDate(null)).toBeNull()
    expect(formatReleaseDate('2026-02-03')).toBe('Feb 3, 2026')
    expect(formatReleaseDate(null)).toBeNull()
  })
})

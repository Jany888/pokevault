import { expect, it } from 'vitest'
import { readCartHistory } from './cartHistory'

it('keeps only known valid unexpired cart links and retains permanent admin links', () => {
  const records = [
    { token: 'A'.repeat(32), editable: true, expires_at: null },
    { token: 'B'.repeat(32), expires_at: '2026-12-01T00:00:00Z' },
    { token: 'C'.repeat(32), expires_at: '2026-12-10T00:00:00Z' },
    { token: 'malformed', expires_at: null },
  ]
  expect(readCartHistory({ getItem: () => JSON.stringify(records) }, Date.parse('2026-12-05T00:00:00Z')).map(row => row.token)).toEqual(['A'.repeat(32), 'C'.repeat(32)])
})

it('handles denied storage and bounds the cart history', () => {
  expect(readCartHistory({ getItem: () => { throw new Error('Blocked') } })).toEqual([])
  const rows = Array.from({ length: 110 }, (_, index) => ({ token: String(index).padStart(32, 'A'), expires_at: null }))
  expect(readCartHistory({ getItem: () => JSON.stringify(rows) })).toHaveLength(100)
})

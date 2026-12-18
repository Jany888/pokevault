import { describe, expect, it } from 'vitest'
import {
  createDefaultLocalBinderState,
  deleteBinderPageSheet,
  insertBinderPageSheet,
  parseBinderPlanFile,
  serializeBinderPlanFile,
  swapBinderPages,
} from './binderLocalStore'

describe('binderLocalStore utilities', () => {
  it('round-trips .pokevault-binder.json with placements and embedded local artwork', () => {
    const base = createDefaultLocalBinderState()
    const state = {
      planner: {
        ...base.planner,
        name: 'Kanto 3x3 Master',
        cols: 3,
        rows: 3,
        pages: 12,
        outer_color: '#7f1d1d',
        cover_artwork_id: 'local_art_1',
        placements: [
          {
            id: 'pl_1',
            type: 'card',
            page: 1,
            row: 0,
            col: 0,
            span_cols: 1,
            span_rows: 1,
            span_spread: false,
            card_ref: { item_key: 'pub:card-1:normal', card_id: 'card-1', name: 'Pikachu', number: '025' },
          },
          {
            id: 'pl_art',
            type: 'artwork',
            artwork_id: 'local_art_1',
            page: 2,
            row: 0,
            col: 0,
            span_cols: 2,
            span_rows: 2,
            span_spread: false,
          },
        ],
      },
      cards: [{ item_key: 'pub:card-1:normal', card_id: 'card-1', name: 'Pikachu', number: '025' }],
      artworks: [
        { id: 'local_art_1', name: 'Kanto Cover', width: 630, height: 880, byte_size: 120, optimized: true, data_url: 'data:image/png;base64,AAAA' },
      ],
    }

    const serialized = serializeBinderPlanFile(state)
    const parsed = parseBinderPlanFile(serialized)
    expect(parsed.planner.name).toBe('Kanto 3x3 Master')
    expect(parsed.planner.cover_artwork_id).toBe('local_art_1')
    expect(parsed.planner.placements).toHaveLength(2)
    expect(parsed.artworks).toHaveLength(1)
    expect(parsed.artworks[0].data_url).toBe('data:image/png;base64,AAAA')
  })

  it('rejects invalid or wrong-format binder plan files', () => {
    expect(() => parseBinderPlanFile('not-json')).toThrow()
    expect(() => parseBinderPlanFile(JSON.stringify({ format: 'wrong', planner: {} }))).toThrow(/Unsupported file format/)
  })

  it('inserts, deletes, and swaps binder pages cleanly', () => {
    const planner = {
      cols: 3,
      rows: 3,
      pages: 6,
      placements: [
        { id: 'p1', type: 'card', page: 1, row: 0, col: 0, span_cols: 1, span_rows: 1, span_spread: false },
        { id: 'p4', type: 'card', page: 4, row: 0, col: 0, span_cols: 1, span_rows: 1, span_spread: false },
      ],
    }
    const inserted = insertBinderPageSheet(planner, 2)
    expect(inserted.pages).toBe(8)
    expect(inserted.placements.find(p => p.id === 'p1').page).toBe(1)
    expect(inserted.placements.find(p => p.id === 'p4').page).toBe(6)

    const swapped = swapBinderPages(inserted, 1, 6)
    expect(swapped.placements.find(p => p.id === 'p1').page).toBe(6)
    expect(swapped.placements.find(p => p.id === 'p4').page).toBe(1)

    const deleted = deleteBinderPageSheet(inserted, 3)
    expect(deleted.pages).toBe(6)
    expect(deleted.placements.find(p => p.id === 'p4').page).toBe(4)
  })
})

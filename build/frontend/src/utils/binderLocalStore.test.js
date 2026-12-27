import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDefaultLocalBinderState,
  deleteBinderPageSheet,
  insertBinderPageSheet,
  loadDefaultCoverLogoSize,
  parseBinderPlanFile,
  saveDefaultCoverLogoSize,
  serializeBinderPlanFile,
  swapBinderPages,
} from './binderLocalStore'
import {
  coverPdfFilename,
  getDefaultCoverPhysicalSizeMm,
  planCoverPdfTiles,
} from './binderArtworkPdf'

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

  it('persists cover zoom/position, official collection logo, default logo size, and plans painting cover PDF tiles', () => {
    const store = new Map()
    vi.stubGlobal('localStorage', {
      getItem: key => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: key => store.delete(key),
      clear: () => store.clear(),
    })

    expect(loadDefaultCoverLogoSize()).toBe(55)
    expect(saveDefaultCoverLogoSize(68)).toBe(68)
    expect(loadDefaultCoverLogoSize()).toBe(68)
    expect(saveDefaultCoverLogoSize(999)).toBe(100)
    expect(saveDefaultCoverLogoSize(1)).toBe(10)

    const base = createDefaultLocalBinderState()
    const serialized = serializeBinderPlanFile({
      ...base,
      planner: {
        ...base.planner,
        name: 'Obsidian Flames Binder',
        cover_artwork_id: 'art_1',
        cover_zoom: 0.7,
        cover_offset_x: -18,
        cover_offset_y: 12,
        cover_logo_set_id: 'sv3_en',
        cover_logo_url: '/api/images/set/sv3_en/logo',
        cover_logo_size: 68,
        cover_logo_x: 0,
        cover_logo_y: -30,
      },
      artworks: [
        { id: 'art_1', name: 'Cover', width: 630, height: 880, byte_size: 100, optimized: true, data_url: 'data:image/png;base64,AAAA' },
      ],
    })
    const parsed = parseBinderPlanFile(serialized)
    expect(parsed.planner.cover_zoom).toBeCloseTo(0.7)
    expect(parsed.planner.cover_offset_x).toBe(-18)
    expect(parsed.planner.cover_offset_y).toBe(12)
    expect(parsed.planner.cover_logo_set_id).toBe('sv3_en')
    expect(parsed.planner.cover_logo_url).toBe('/api/images/set/sv3_en/logo')
    expect(parsed.planner.cover_logo_size).toBe(68)
    expect(parsed.planner.cover_logo_y).toBe(-30)

    // Physical binder cover size defaults & 1:1 multi-page tiling vs 1-page fit
    expect(getDefaultCoverPhysicalSizeMm(2, 2)).toEqual({ widthMm: 165, heightMm: 215 })
    expect(getDefaultCoverPhysicalSizeMm(3, 3)).toEqual({ widthMm: 240, heightMm: 305 })
    expect(getDefaultCoverPhysicalSizeMm(4, 4)).toEqual({ widthMm: 325, heightMm: 405 })

    const actual3x3 = planCoverPdfTiles(240, 305, 'a4', 'actual')
    expect(actual3x3.orientation).toBe('landscape')
    expect(actual3x3.cols).toBe(1)
    expect(actual3x3.rows).toBe(2)
    expect(actual3x3.pages).toHaveLength(2)

    const portrait3x3 = planCoverPdfTiles(240, 305, 'a4', 'actual', { orientation: 'portrait' })
    expect(portrait3x3.cols).toBe(2)
    expect(portrait3x3.rows).toBe(2)
    expect(portrait3x3.pages).toHaveLength(4)

    const fit3x3 = planCoverPdfTiles(240, 305, 'a4', 'fit')
    expect(fit3x3.pages).toHaveLength(1)
    expect(fit3x3.scaleMode).toBe('fit')

    expect(coverPdfFilename('Obsidian Flames', 'outline')).toBe('obsidian-flames-paint-outline.pdf')
  })
})

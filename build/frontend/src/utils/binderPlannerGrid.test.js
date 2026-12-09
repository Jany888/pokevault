import { describe, expect, it } from 'vitest'
import {
  buildOccupancyMap,
  cellKey,
  getPlacementCells,
  placeOrSwapPlacement,
  previewResizeOverflow,
  spreadForPage,
  spreadPages,
  totalSpreads,
} from './binderPlannerGrid'

describe('binderPlannerGrid', () => {
  it('maps book spreads with Page 1 on the right and last page on the left', () => {
    expect(totalSpreads(40)).toBe(23)
    expect(spreadPages(0, 40)).toEqual({ left: null, right: null, kind: 'front-cover' })
    expect(spreadPages(1, 40)).toEqual({ left: null, right: 1, kind: 'first-page' })
    expect(spreadPages(2, 40)).toEqual({ left: 2, right: 3, kind: 'double' })
    expect(spreadPages(21, 40)).toEqual({ left: 40, right: null, kind: 'last-page' })
    expect(spreadPages(22, 40)).toEqual({ left: null, right: null, kind: 'back-cover' })
    expect(spreadForPage(1, 40)).toBe(1)
    expect(spreadForPage(2, 40)).toBe(2)
    expect(spreadForPage(3, 40)).toBe(2)
    expect(spreadForPage(40, 40)).toBe(21)
  })

  it('swaps two placed cards cleanly and rejects dropping a card onto an artwork', () => {
    const grid = { cols: 3, rows: 3, pages: 40 }
    const cardA = { id: 'a', type: 'card', page: 1, row: 0, col: 0, span_cols: 1, span_rows: 1, card_ref: { item_key: 'k1', name: 'A' } }
    const cardB = { id: 'b', type: 'card', page: 1, row: 0, col: 1, span_cols: 1, span_rows: 1, card_ref: { item_key: 'k2', name: 'B' } }
    const art = { id: 'art1', type: 'artwork', page: 2, row: 0, col: 0, span_cols: 2, span_rows: 2, artwork_id: 'x' }

    const swapped = placeOrSwapPlacement([cardA, cardB, art], cardA, { page: 1, row: 0, col: 1 }, grid)
    expect(swapped.ok).toBe(true)
    expect(swapped.swapped).toBe(true)
    const nextA = swapped.placements.find(item => item.id === 'a')
    const nextB = swapped.placements.find(item => item.id === 'b')
    expect([nextA.col, nextB.col]).toEqual([1, 0])

    const blocked = placeOrSwapPlacement([cardA, art], cardA, { page: 2, row: 1, col: 1 }, grid)
    expect(blocked.ok).toBe(false)
  })

  it('supports 2-page spread artwork (e.g. 6x3 on a 3x3 binder) and detects resize overflow', () => {
    const spreadArt = {
      id: 'spread1',
      type: 'artwork',
      page: 2,
      row: 0,
      col: 0,
      span_cols: 6,
      span_rows: 3,
      span_spread: true,
      artwork_id: 'art_pano',
    }
    const cells = getPlacementCells(spreadArt, 3, 3, 40)
    expect(cells).toHaveLength(18)
    const occ = buildOccupancyMap([spreadArt], 3, 3, 40)
    expect(occ.get(cellKey(2, 0, 0)).tileCol).toBe(0)
    expect(occ.get(cellKey(3, 2, 2)).tileCol).toBe(5)
    expect(occ.get(cellKey(3, 2, 2)).tileRow).toBe(2)

    // Page 1 is a single right-hand page, so 2-page spread is disallowed there.
    expect(getPlacementCells({ ...spreadArt, page: 1 }, 3, 3, 40)).toBeNull()

    // Shrinking to 2x2 overflows the 6x3 spread artwork.
    const overflow = previewResizeOverflow([spreadArt], 2, 2, 40)
    expect(overflow.overflowCount).toBe(1)
    expect(overflow.overflowArtworks).toBe(1)
  })
})

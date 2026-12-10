import { describe, expect, it } from 'vitest'
import {
  artworkTileLayoutStyles,
  autoAddCardsInOrder,
  buildOccupancyMap,
  cellKey,
  getPlacementCells,
  placeOrSwapPlacement,
  previewResizeOverflow,
  shiftCardsFromPlacement,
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

  it('auto-adds cards in reading order only when no cards are placed and skips artworks', () => {
    const grid = { cols: 2, rows: 2, pages: 2 } // 8 total slots
    const art = { id: 'art1', type: 'artwork', page: 1, row: 0, col: 1, span_cols: 1, span_rows: 1, artwork_id: 'a1' }
    const cards = [
      { source_kind: 'binder', source_id: '1', item_key: 'k1', name: 'C1', number: '1' },
      { source_kind: 'binder', source_id: '1', item_key: 'k2', name: 'C2', number: '2' },
      { source_kind: 'binder', source_id: '1', item_key: 'k3', name: 'C3', number: '3' },
    ]
    const added = autoAddCardsInOrder([art], cards, grid)
    expect(added.ok).toBe(true)
    expect(added.addedCount).toBe(3)
    const placedCards = added.placements.filter(p => p.type === 'card')
    // Slot (1,0,1) had artwork, so cards land at (1,0,0), (1,1,0), (1,1,1)
    expect(placedCards.map(p => `${p.page}:${p.row}:${p.col}`)).toEqual(['1:0:0', '1:1:0', '1:1:1'])

    // Rejects auto-add when cards are already placed
    const rejected = autoAddCardsInOrder(added.placements, cards, grid)
    expect(rejected.ok).toBe(false)
  })

  it('ripple-shifts X X X O -> X O X X around anchored artworks, shifts backward, and blocks when full', () => {
    const grid = { cols: 2, rows: 2, pages: 2 }
    // Slots: (1,0,0)=X1, (1,0,1)=X2, (1,1,0)=Artwork, (1,1,1)=X3, (2,0,0)=O (empty), (2,0,1)=X4
    const x1 = { id: 'x1', type: 'card', page: 1, row: 0, col: 0, span_cols: 1, span_rows: 1, card_ref: { item_key: 'k1', name: 'X1' } }
    const x2 = { id: 'x2', type: 'card', page: 1, row: 0, col: 1, span_cols: 1, span_rows: 1, card_ref: { item_key: 'k2', name: 'X2' } }
    const art = { id: 'art', type: 'artwork', page: 1, row: 1, col: 0, span_cols: 1, span_rows: 1, artwork_id: 'a' }
    const x3 = { id: 'x3', type: 'card', page: 1, row: 1, col: 1, span_cols: 1, span_rows: 1, card_ref: { item_key: 'k3', name: 'X3' } }
    const x4 = { id: 'x4', type: 'card', page: 2, row: 0, col: 1, span_cols: 1, span_rows: 1, card_ref: { item_key: 'k4', name: 'X4' } }

    // Click 2nd X (x2) and shift forward: X1 stays (1,0,0), (1,0,1) becomes empty, X2 -> (1,1,1), X3 hops artwork -> (2,0,0), X4 untouched at (2,0,1)
    const forward = shiftCardsFromPlacement([x1, x2, art, x3, x4], 'x2', 'forward', grid)
    expect(forward.ok).toBe(true)
    const byId = Object.fromEntries(forward.placements.map(p => [p.id, `${p.page}:${p.row}:${p.col}`]))
    expect(byId).toEqual({
      x1: '1:0:0',
      art: '1:1:0',
      x2: '1:1:1',
      x3: '2:0:0',
      x4: '2:0:1',
    })

    // Shifting backward from x3 restores X X X O
    const backward = shiftCardsFromPlacement(forward.placements, 'x3', 'backward', grid)
    expect(backward.ok).toBe(true)
    const backById = Object.fromEntries(backward.placements.map(p => [p.id, `${p.page}:${p.row}:${p.col}`]))
    expect(backById).toEqual({
      x1: '1:0:0',
      x2: '1:0:1',
      art: '1:1:0',
      x3: '1:1:1',
      x4: '2:0:1',
    })

    // Full binder blocks forward shift without dropping any card
    const fullGrid = { cols: 2, rows: 1, pages: 2 } // 4 slots total
    const full = [
      { id: 'c1', type: 'card', page: 1, row: 0, col: 0, span_cols: 1, span_rows: 1, card_ref: { item_key: '1' } },
      { id: 'c2', type: 'card', page: 1, row: 0, col: 1, span_cols: 1, span_rows: 1, card_ref: { item_key: '2' } },
      { id: 'c3', type: 'card', page: 2, row: 0, col: 0, span_cols: 1, span_rows: 1, card_ref: { item_key: '3' } },
      { id: 'c4', type: 'card', page: 2, row: 0, col: 1, span_cols: 1, span_rows: 1, card_ref: { item_key: '4' } },
    ]
    const blocked = shiftCardsFromPlacement(full, 'c2', 'forward', fullGrid)
    expect(blocked.ok).toBe(false)
    expect(blocked.error).toMatch(/No empty pocket ahead/)
  })

  it('computes unclipped artwork zoom/pan styles without object-fit cover clipping', () => {
    // Wide 2:1 landscape artwork in a 1x1 (63:88) card zoomed out to 0.4
    const tile = artworkTileLayoutStyles(
      { span_cols: 1, span_rows: 1, zoom: 0.4, offset_x: 15, offset_y: -10, aspect_ratio: 2.0 },
      0,
      0,
    )
    expect(tile.imageStyle.objectFit).toBeUndefined()
    expect(parseFloat(tile.imageStyle.width)).toBeCloseTo((2.0 / (63 / 88)) * 100, 2)
    expect(tile.imageStyle.height).toBe('100%')
    expect(tile.transformStyle.transform).toBe('translate(15%, -10%) scale(0.4)')

    // 2x1 multi-card composite editor vs individual pocket tile share identical imageStyle & transformStyle
    const placement2x1 = { span_cols: 2, span_rows: 1, zoom: 1.5, offset_x: -20, offset_y: 5, aspect_ratio: 2.5 }
    const editor = artworkTileLayoutStyles(placement2x1, 0, 0, 2.5, { fullComposite: true })
    const rightTile = artworkTileLayoutStyles(placement2x1, 0, 1, 2.5)
    expect(editor.imageStyle).toEqual(rightTile.imageStyle)
    expect(editor.transformStyle.transform).toBe(rightTile.transformStyle.transform)
    expect(rightTile.stageStyle.width).toBe('200%')
    expect(rightTile.stageStyle.left).toBe('-100%')
  })
})

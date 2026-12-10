/**
 * Pure grid, spread, drag-and-drop swap, and artwork tiling helpers for Binder Planner.
 *
 * Book geometry (pages is always an even number >= 2):
 *   Sheet 0: front = Outer Front Cover, back = Inside Front Cover
 *   Sheet 1..N (N = pages / 2): front = Page (2*k - 1), back = Page (2*k)
 *   Sheet N + 1: front = Inside Back Cover, back = Outer Back Cover
 *
 * When open at spreadIndex:
 *   0         -> Closed front cover
 *   1         -> Inside Front Cover (left) | Page 1 (right)
 *   2         -> Page 2 (left)             | Page 3 (right)   [2-page spread]
 *   k         -> Page 2k-2 (left)          | Page 2k-1 (right)
 *   N + 1     -> Page `pages` (left)       | Inside Back Cover (right)
 *   N + 2     -> Closed back cover
 */

export function totalSpreads(pages) {
  return Math.floor(pages / 2) + 3
}

export function spreadPages(spreadIndex, pages) {
  const half = Math.floor(pages / 2)
  if (spreadIndex <= 0) return { left: null, right: null, kind: 'front-cover' }
  if (spreadIndex === 1) return { left: null, right: 1, kind: 'first-page' }
  if (spreadIndex === half + 1) return { left: pages, right: null, kind: 'last-page' }
  if (spreadIndex >= half + 2) return { left: null, right: null, kind: 'back-cover' }
  return { left: spreadIndex * 2 - 2, right: spreadIndex * 2 - 1, kind: 'double' }
}

export function spreadForPage(page, pages) {
  const clamped = Math.max(1, Math.min(pages, Number(page) || 1))
  if (clamped === 1) return 1
  if (clamped === pages) return Math.floor(pages / 2) + 1
  return Math.floor(clamped / 2) + 1
}

export function isSpreadStartPage(page, pages) {
  return page >= 2 && page < pages && page % 2 === 0
}

export function cellKey(page, row, col) {
  return `${page}:${row}:${col}`
}

export function getPlacementCells(placement, cols, rows, pages) {
  const page = Number(placement.page)
  const row = Number(placement.row)
  const col = Number(placement.col)
  const spanCols = Number(placement.span_cols || 1)
  const spanRows = Number(placement.span_rows || 1)
  const spanSpread = Boolean(placement.span_spread)

  if (page < 1 || page > pages || row < 0 || col < 0 || spanCols < 1 || spanRows < 1) return null
  if (row + spanRows > rows) return null

  if (spanSpread) {
    if (!isSpreadStartPage(page, pages)) return null
    if (col + spanCols > cols * 2) return null
    const cells = []
    for (let dr = 0; dr < spanRows; dr++) {
      for (let dc = 0; dc < spanCols; dc++) {
        const absCol = col + dc
        if (absCol < cols) cells.push({ page, row: row + dr, col: absCol, tileRow: dr, tileCol: dc })
        else cells.push({ page: page + 1, row: row + dr, col: absCol - cols, tileRow: dr, tileCol: dc })
      }
    }
    return cells
  }

  if (col + spanCols > cols) return null
  const cells = []
  for (let dr = 0; dr < spanRows; dr++) {
    for (let dc = 0; dc < spanCols; dc++) {
      cells.push({ page, row: row + dr, col: col + dc, tileRow: dr, tileCol: dc })
    }
  }
  return cells
}

export function buildOccupancyMap(placements, cols, rows, pages) {
  const map = new Map()
  for (const placement of placements || []) {
    const cells = getPlacementCells(placement, cols, rows, pages)
    if (!cells) continue
    for (const cell of cells) {
      map.set(cellKey(cell.page, cell.row, cell.col), { placement, tileRow: cell.tileRow, tileCol: cell.tileCol })
    }
  }
  return map
}

export function placeOrSwapPlacement(placements, incoming, target, { cols, rows, pages }) {
  const existing = placements || []
  const moving = incoming.id ? existing.find(item => item.id === incoming.id) : null
  const withoutMoving = moving ? existing.filter(item => item.id !== moving.id) : existing

  // Normalize target anchor for a 2-page spread artwork dropped on the right page of a spread.
  let targetPage = Number(target.page)
  let targetCol = Number(target.col)
  const targetRow = Number(target.row)
  const spanCols = Number(incoming.span_cols || 1)
  const spanRows = Number(incoming.span_rows || 1)
  let spanSpread = Boolean(incoming.span_spread)

  if (spanSpread && targetPage > 2 && targetPage < pages && targetPage % 2 === 1) {
    // Dropped on the right page of a double spread: shift anchor to left page's combined coordinate.
    targetPage = targetPage - 1
    targetCol = targetCol + cols
  }

  const candidate = {
    ...incoming,
    id: incoming.id || `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    page: targetPage,
    row: targetRow,
    col: targetCol,
    span_cols: spanCols,
    span_rows: spanRows,
    span_spread: spanSpread,
  }

  const targetCells = getPlacementCells(candidate, cols, rows, pages)
  if (!targetCells) {
    return { ok: false, error: spanSpread ? 'This 2-page artwork does not fit at that position (double-page spread required).' : 'This item does not fit within the page grid at that slot.' }
  }

  const occ = buildOccupancyMap(withoutMoving, cols, rows, pages)
  const collidingMap = new Map()
  for (const cell of targetCells) {
    const hit = occ.get(cellKey(cell.page, cell.row, cell.col))
    if (hit) collidingMap.set(hit.placement.id, hit.placement)
  }
  const collisions = Array.from(collidingMap.values())

  if (collisions.length === 0) {
    return { ok: true, placements: [...withoutMoving, candidate], swapped: false }
  }

  // Direct swap when dragging an already-placed item onto a single item of matching dimensions.
  if (moving && collisions.length === 1) {
    const other = collisions[0]
    const sameShape =
      Number(other.span_cols || 1) === Number(moving.span_cols || 1) &&
      Number(other.span_rows || 1) === Number(moving.span_rows || 1) &&
      Boolean(other.span_spread) === Boolean(moving.span_spread)
    if (sameShape) {
      const movedOther = {
        ...other,
        page: moving.page,
        row: moving.row,
        col: moving.col,
      }
      const otherCells = getPlacementCells(movedOther, cols, rows, pages)
      if (otherCells) {
        const rest = withoutMoving.filter(item => item.id !== other.id)
        const restOcc = buildOccupancyMap(rest, cols, rows, pages)
        const otherBlocked = otherCells.some(cell => restOcc.has(cellKey(cell.page, cell.row, cell.col)))
        if (!otherBlocked) {
          return { ok: true, placements: [...rest, candidate, movedOther], swapped: true }
        }
      }
    }
  }

  return { ok: false, error: 'Target slot is occupied. Move or remove the overlapping item first.' }
}

export function previewResizeOverflow(placements, newCols, newRows, newPages) {
  let overflowCards = 0
  let overflowArtworks = 0
  const kept = []
  for (const item of placements || []) {
    if (getPlacementCells(item, newCols, newRows, newPages)) {
      kept.push(item)
    } else if (item.type === 'card') {
      overflowCards += 1
    } else {
      overflowArtworks += 1
    }
  }
  return {
    kept,
    overflowCount: overflowCards + overflowArtworks,
    overflowCards,
    overflowArtworks,
  }
}

/**
 * Auto-add an ordered list of cards into an empty binder (no placed cards),
 * filling non-artwork pockets in reading order (Page 1, Row 0, Col 0 -> ... -> Page N).
 */
export function autoAddCardsInOrder(existingPlacements, cards, { cols, rows, pages }) {
  const existing = existingPlacements || []
  if (existing.some(item => item.type === 'card')) {
    return { ok: false, error: 'Binder already has placed cards. Remove all placed cards first to auto-add in order.' }
  }
  const occ = buildOccupancyMap(existing, cols, rows, pages)
  const added = []
  let cardIdx = 0
  const list = cards || []
  for (let page = 1; page <= pages && cardIdx < list.length; page++) {
    for (let row = 0; row < rows && cardIdx < list.length; row++) {
      for (let col = 0; col < cols && cardIdx < list.length; col++) {
        if (occ.has(cellKey(page, row, col))) continue
        const card = list[cardIdx++]
        added.push({
          id: `pl_${Date.now().toString(36)}_${cardIdx}_${Math.random().toString(36).slice(2, 6)}`,
          type: 'card',
          page,
          row,
          col,
          span_cols: 1,
          span_rows: 1,
          span_spread: false,
          card_ref: {
            source_kind: card.source_kind,
            source_id: card.source_id,
            item_key: card.item_key,
            card_id: card.card_id,
            variant_key: card.variant_key,
            variant_name: card.variant_name,
            pokedex_entry_id: card.pokedex_entry_id,
            is_placeholder: Boolean(card.is_placeholder),
            name: card.name,
            number: card.number,
            image: card.image,
          },
        })
      }
    }
  }
  return {
    ok: true,
    placements: [...existing, ...added],
    addedCount: added.length,
    remainingCount: Math.max(0, list.length - added.length),
  }
}

/**
 * Ripple-shift cards forward ('forward') or backward ('backward') starting from a
 * placed card up to the nearest empty pocket, skipping over anchored artworks.
 *
 * Example (forward on 2nd X in X X X O):
 *   [X1, X2, X3, O] -> [X1, O, X2, X3]
 */
export function shiftCardsFromPlacement(placements, targetPlacementId, direction, { cols, rows, pages }) {
  const existing = placements || []
  const target = existing.find(item => item.id === targetPlacementId && item.type === 'card')
  if (!target) {
    return { ok: false, error: 'Select a placed card to shift.' }
  }

  const occ = buildOccupancyMap(existing, cols, rows, pages)
  // Build ordered sequence of non-artwork single pockets across the book.
  const sequence = []
  let startIdx = -1
  for (let page = 1; page <= pages; page++) {
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const hit = occ.get(cellKey(page, row, col))
        if (hit && hit.placement.type === 'artwork') continue
        const cardPlacement = hit?.placement?.type === 'card' ? hit.placement : null
        const idx = sequence.length
        if (cardPlacement?.id === targetPlacementId) startIdx = idx
        sequence.push({ page, row, col, placement: cardPlacement })
      }
    }
  }

  if (startIdx < 0) {
    return { ok: false, error: 'Selected card was not found in the binder grid.' }
  }

  const movedById = new Map()
  if (direction === 'backward') {
    let emptyIdx = -1
    for (let i = startIdx - 1; i >= 0; i--) {
      if (!sequence[i].placement) {
        emptyIdx = i
        break
      }
    }
    if (emptyIdx < 0) {
      return { ok: false, error: 'No empty pocket before this card — unlock/resize binder or remove a card first.' }
    }
    for (let k = emptyIdx; k < startIdx; k++) {
      const movingCard = sequence[k + 1].placement
      if (movingCard) {
        movedById.set(movingCard.id, {
          ...movingCard,
          page: sequence[k].page,
          row: sequence[k].row,
          col: sequence[k].col,
        })
      }
    }
  } else {
    let emptyIdx = -1
    for (let i = startIdx + 1; i < sequence.length; i++) {
      if (!sequence[i].placement) {
        emptyIdx = i
        break
      }
    }
    if (emptyIdx < 0) {
      return { ok: false, error: 'No empty pocket ahead — unlock/resize binder or remove a card first.' }
    }
    for (let k = emptyIdx; k > startIdx; k--) {
      const movingCard = sequence[k - 1].placement
      if (movingCard) {
        movedById.set(movingCard.id, {
          ...movingCard,
          page: sequence[k].page,
          row: sequence[k].row,
          col: sequence[k].col,
        })
      }
    }
  }

  const nextPlacements = existing.map(item => movedById.get(item.id) || item)
  return {
    ok: true,
    placements: nextPlacements,
    movedTarget: movedById.get(targetPlacementId) || target,
  }
}

/**
 * Compute unclipped composite stage, transform wrapper, and natural-aspect image styles
 * for one tile (tileCol, tileRow) of a (spanCols x spanRows) artwork placement.
 *
 * Avoids `object-fit: cover` on `<img>` so zooming out (< 1) or panning reveals the full
 * unclipped source artwork identically in the modal editor, binder pockets, and 300-DPI PDF.
 */
export function artworkTileLayoutStyles(
  placement,
  tileRow = 0,
  tileCol = 0,
  measuredAspectRatio = null,
  { fullComposite = false } = {},
) {
  const spanCols = Math.max(1, Number(placement?.span_cols || 1))
  const spanRows = Math.max(1, Number(placement?.span_rows || 1))
  const zoom = Math.max(0.2, Math.min(5, Number(placement?.zoom ?? 1)))
  const offsetX = Number(placement?.offset_x ?? 0)
  const offsetY = Number(placement?.offset_y ?? 0)
  const boxRatio = (spanCols * 63) / (spanRows * 88)
  const rawAspect = Number(measuredAspectRatio || placement?.aspect_ratio || 0)
  const imgRatio = rawAspect > 0.05 ? rawAspect : boxRatio

  const stageStyle = fullComposite
    ? {
        position: 'absolute',
        width: '100%',
        height: '100%',
        left: '0%',
        top: '0%',
        overflow: 'visible',
        pointerEvents: 'none',
      }
    : {
        position: 'absolute',
        width: `${spanCols * 100}%`,
        height: `${spanRows * 100}%`,
        left: `${-tileCol * 100}%`,
        top: `${-tileRow * 100}%`,
        overflow: 'visible',
        pointerEvents: 'none',
      }

  const transformStyle = {
    position: 'relative',
    width: '100%',
    height: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
    transform: `translate(${offsetX}%, ${offsetY}%) scale(${zoom})`,
    transformOrigin: 'center center',
  }

  const imageStyle =
    imgRatio >= boxRatio
      ? {
          width: `${(imgRatio / boxRatio) * 100}%`,
          height: '100%',
          maxWidth: 'none',
          maxHeight: 'none',
          flexShrink: 0,
          display: 'block',
          pointerEvents: 'none',
        }
      : {
          width: '100%',
          height: `${(boxRatio / imgRatio) * 100}%`,
          maxWidth: 'none',
          maxHeight: 'none',
          flexShrink: 0,
          display: 'block',
          pointerEvents: 'none',
        }

  return { stageStyle, transformStyle, imageStyle }
}

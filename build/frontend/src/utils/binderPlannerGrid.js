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
 * Compute CSS background-style crop parameters for one tile (tileCol, tileRow)
 * inside a (spanCols x spanRows) artwork placement with zoom & offset (-100..100).
 */
export function artworkTileImageStyle(placement, tileRow, tileCol) {
  const spanCols = Math.max(1, Number(placement.span_cols || 1))
  const spanRows = Math.max(1, Number(placement.span_rows || 1))
  const zoom = Math.max(0.5, Math.min(5, Number(placement.zoom ?? 1)))
  const offsetX = Number(placement.offset_x ?? 0)
  const offsetY = Number(placement.offset_y ?? 0)
  // Full composite is (spanCols * 100%) wide and (spanRows * 100%) tall relative to one pocket cell.
  return {
    position: 'absolute',
    width: `${spanCols * 100}%`,
    height: `${spanRows * 100}%`,
    left: `${-tileCol * 100}%`,
    top: `${-tileRow * 100}%`,
    maxWidth: 'none',
    objectFit: 'cover',
    transform: `translate(${offsetX}%, ${offsetY}%) scale(${zoom})`,
    transformOrigin: 'center center',
    pointerEvents: 'none',
  }
}

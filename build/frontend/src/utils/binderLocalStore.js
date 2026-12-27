/**
 * 100% client-side storage, artwork encoding, page operations, PNG spread renderer,
 * and .pokevault-binder.json export/import for the Public Binder / Page Planner.
 * Never persists non-admin data or uploaded artwork to the server.
 */

import { buildOccupancyMap, cellKey, spreadPages } from './binderPlannerGrid'
import { renderBinderCoverCanvas } from './binderArtworkPdf'

export const PUBLIC_BINDER_SIZES = [
  { id: '2x2', name: '2×2 (160 cards)', cols: 2, rows: 2, pages: 40, capacity: 160 },
  { id: '3x3', name: '3×3 (360 cards)', cols: 3, rows: 3, pages: 40, capacity: 360 },
  { id: '4x3', name: '4×3 (480 cards)', cols: 4, rows: 3, pages: 40, capacity: 480 },
  { id: '4x3_xl', name: '4×3 XL (624 cards)', cols: 4, rows: 3, pages: 52, capacity: 624 },
  { id: '4x4', name: '4×4 (1024 cards)', cols: 4, rows: 4, pages: 64, capacity: 1024 },
]

export const BINDER_PLAN_FORMAT = 'pokevault-binder-plan'
export const BINDER_PLAN_VERSION = 1
export const SOFT_ARTWORK_WARNING_BYTES = 15 * 1024 * 1024 // 15 MB soft warning

const IDB_NAME = 'pokevault-public-binder-planner-v1'
const IDB_STORE = 'drafts'
const IDB_KEY = 'current'
const FALLBACK_LS_KEY = 'pokevault-public-binder-draft-v1'
export const DEFAULT_COVER_LOGO_SIZE_KEY = 'pokevault-default-cover-logo-size-v1'

export function loadDefaultCoverLogoSize() {
  try {
    const raw = Number(localStorage.getItem(DEFAULT_COVER_LOGO_SIZE_KEY))
    if (Number.isFinite(raw) && raw >= 10 && raw <= 100) return Math.round(raw)
  } catch {
    // ignore storage errors
  }
  return 55
}

export function saveDefaultCoverLogoSize(sizePct) {
  const clamped = Math.max(10, Math.min(100, Math.round(Number(sizePct) || 55)))
  try {
    localStorage.setItem(DEFAULT_COVER_LOGO_SIZE_KEY, String(clamped))
  } catch {
    // ignore storage errors
  }
  return clamped
}

export function createDefaultLocalBinderState() {
  return {
    planner: {
      id: 'local_binder',
      name: 'My Binder Plan',
      size_id: '3x3',
      cols: 3,
      rows: 3,
      pages: 12,
      outer_color: '#1e293b',
      inside_color: '#0f172a',
      cover_artwork_id: null,
      cover_zoom: 1,
      cover_offset_x: 0,
      cover_offset_y: 0,
      cover_logo_set_id: null,
      cover_logo_url: null,
      cover_logo_size: loadDefaultCoverLogoSize(),
      cover_logo_x: 0,
      cover_logo_y: 0,
      show_cover_title: true,
      placements: [],
    },
    cards: [],
    artworks: [],
  }
}

function openBinderDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    const req = indexedDB.open(IDB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('Could not open IndexedDB'))
  })
}

export async function loadLocalBinderState() {
  try {
    const db = await openBinderDb()
    const saved = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly')
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY)
      req.onsuccess = () => resolve(req.result || null)
      req.onerror = () => reject(req.error)
    })
    db.close()
    if (saved && typeof saved === 'object' && saved.planner) {
      return normalizeLocalBinderState(saved)
    }
  } catch {
    // Fall back to localStorage when IndexedDB is unavailable or blocked.
  }
  try {
    const raw = localStorage.getItem(FALLBACK_LS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && parsed.planner) {
        return normalizeLocalBinderState(parsed)
      }
    }
  } catch {
    // Ignore malformed fallback storage.
  }
  return createDefaultLocalBinderState()
}

export async function saveLocalBinderState(state) {
  const normalized = normalizeLocalBinderState(state)
  try {
    const db = await openBinderDb()
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).put(normalized, IDB_KEY)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
    return true
  } catch {
    try {
      localStorage.setItem(FALLBACK_LS_KEY, JSON.stringify(normalized))
      return true
    } catch {
      return false
    }
  }
}

export function normalizeLocalBinderState(raw) {
  const fallback = createDefaultLocalBinderState()
  const p = raw?.planner && typeof raw.planner === 'object' ? raw.planner : fallback.planner
  const cols = Math.max(1, Math.min(6, Number(p.cols) || 3))
  const rows = Math.max(1, Math.min(6, Number(p.rows) || 3))
  let pages = Math.max(2, Math.min(200, Number(p.pages) || 12))
  if (pages % 2 !== 0) pages += 1

  const artworks = Array.isArray(raw?.artworks)
    ? raw.artworks
        .filter(item => item && typeof item === 'object' && item.id && typeof item.data_url === 'string')
        .map(item => ({
          id: String(item.id),
          name: String(item.name || 'Artwork').trim() || 'Artwork',
          group: item.group ? String(item.group).trim() : null,
          width: Number(item.width) || 630,
          height: Number(item.height) || 880,
          byte_size: Number(item.byte_size) || estimateDataUrlBytes(item.data_url),
          optimized: Boolean(item.optimized),
          data_url: item.data_url,
        }))
    : []

  const artworkIds = new Set(artworks.map(a => a.id))
  const coverArtworkId = p.cover_artwork_id && artworkIds.has(String(p.cover_artwork_id))
    ? String(p.cover_artwork_id)
    : null

  const placements = Array.isArray(p.placements)
    ? p.placements
        .filter(item => item && typeof item === 'object' && (item.type === 'card' || item.type === 'artwork'))
        .filter(item => item.type !== 'artwork' || artworkIds.has(String(item.artwork_id)))
        .map((item, idx) => ({
          ...item,
          id: String(item.id || `pl_${idx}_${Date.now().toString(36)}`),
          page: Math.max(1, Math.min(pages, Number(item.page) || 1)),
          row: Math.max(0, Math.min(rows - 1, Number(item.row) || 0)),
          col: Math.max(0, Math.min(cols * 2 - 1, Number(item.col) || 0)),
          span_cols: Math.max(1, Number(item.span_cols) || 1),
          span_rows: Math.max(1, Number(item.span_rows) || 1),
          span_spread: Boolean(item.span_spread),
        }))
    : []

  const cards = Array.isArray(raw?.cards)
    ? raw.cards.filter(item => item && typeof item === 'object' && item.item_key)
    : []

  return {
    planner: {
      id: String(p.id || 'local_binder'),
      name: String(p.name || 'My Binder Plan').trim().slice(0, 120) || 'My Binder Plan',
      size_id: String(p.size_id || `${cols}x${rows}`),
      cols,
      rows,
      pages,
      outer_color: String(p.outer_color || '#1e293b'),
      inside_color: String(p.inside_color || '#0f172a'),
      cover_artwork_id: coverArtworkId,
      cover_zoom: Math.max(0.2, Math.min(5, Number(p.cover_zoom ?? 1) || 1)),
      cover_offset_x: Math.max(-100, Math.min(100, Number(p.cover_offset_x ?? 0) || 0)),
      cover_offset_y: Math.max(-100, Math.min(100, Number(p.cover_offset_y ?? 0) || 0)),
      cover_logo_set_id: p.cover_logo_set_id ? String(p.cover_logo_set_id).slice(0, 120) : null,
      cover_logo_url: typeof p.cover_logo_url === 'string' && p.cover_logo_url.startsWith('/api/images/set/') ? p.cover_logo_url : null,
      cover_logo_size: Math.max(10, Math.min(100, Number(p.cover_logo_size ?? loadDefaultCoverLogoSize()) || 55)),
      cover_logo_x: Math.max(-50, Math.min(50, Number(p.cover_logo_x ?? 0) || 0)),
      cover_logo_y: Math.max(-50, Math.min(50, Number(p.cover_logo_y ?? 0) || 0)),
      show_cover_title: p.show_cover_title !== false,
      placements,
    },
    cards,
    artworks,
  }
}

export function estimateDataUrlBytes(dataUrl) {
  if (typeof dataUrl !== 'string') return 0
  const comma = dataUrl.indexOf(',')
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  return Math.floor((payload.length * 3) / 4)
}

export function totalArtworkBytes(artworks) {
  return (artworks || []).reduce((sum, art) => sum + (Number(art.byte_size) || estimateDataUrlBytes(art.data_url)), 0)
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Could not read the selected image file.'))
    reader.readAsDataURL(file)
  })
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous'
    }
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not decode image.'))
    img.src = src
  })
}

/**
 * Convert a local File into a browser-only artwork record (never uploaded to server).
 * When `optimize` is true, resizes to maxDimension (default 1200px) and encodes WebP/JPEG.
 */
export async function processLocalArtworkFile(
  file,
  { name = '', group = '', optimize = true, maxDimension = 1200, quality = 0.88 } = {},
) {
  if (!file || !String(file.type || '').startsWith('image/')) {
    throw new Error('Please choose a valid image file (PNG, JPG, or WebP).')
  }
  const rawDataUrl = await readFileAsDataUrl(file)
  const img = await loadImageElement(rawDataUrl)
  let width = img.naturalWidth || 630
  let height = img.naturalHeight || 880
  let dataUrl = rawDataUrl

  if (optimize) {
    const longest = Math.max(width, height)
    const scale = longest > maxDimension ? maxDimension / longest : 1
    const targetW = Math.max(1, Math.round(width * scale))
    const targetH = Math.max(1, Math.round(height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = targetW
    canvas.height = targetH
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0, targetW, targetH)
    const isPngWithTransparency = file.type === 'image/png'
    let encoded = canvas.toDataURL('image/webp', quality)
    if (!encoded.startsWith('data:image/webp')) {
      encoded = canvas.toDataURL(isPngWithTransparency ? 'image/png' : 'image/jpeg', quality)
    }
    dataUrl = encoded
    width = targetW
    height = targetH
  }

  const baseName = String(name || file.name?.replace(/\.[^.]+$/, '') || 'Local Artwork').trim() || 'Local Artwork'
  const cleanGroup = String(group || '').trim() || null

  return {
    id: `local_art_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: baseName.slice(0, 80),
    group: cleanGroup ? cleanGroup.slice(0, 60) : null,
    width,
    height,
    byte_size: estimateDataUrlBytes(dataUrl),
    optimized: Boolean(optimize),
    data_url: dataUrl,
  }
}

export function serializeBinderPlanFile({ planner, cards = [], artworks = [] }) {
  const usedArtworkIds = new Set()
  if (planner?.cover_artwork_id) usedArtworkIds.add(String(planner.cover_artwork_id))
  for (const item of planner?.placements || []) {
    if (item.type === 'artwork' && item.artwork_id) {
      usedArtworkIds.add(String(item.artwork_id))
    }
  }
  // Include all artworks in the local library so user doesn't lose unplaced uploaded artwork on export.
  const payload = {
    format: BINDER_PLAN_FORMAT,
    version: BINDER_PLAN_VERSION,
    exported_at: new Date().toISOString(),
    planner: {
      name: planner?.name || 'My Binder Plan',
      size_id: planner?.size_id || `${planner?.cols || 3}x${planner?.rows || 3}`,
      cols: Number(planner?.cols || 3),
      rows: Number(planner?.rows || 3),
      pages: Number(planner?.pages || 12),
      outer_color: planner?.outer_color || '#1e293b',
      inside_color: planner?.inside_color || '#0f172a',
      cover_artwork_id: planner?.cover_artwork_id || null,
      cover_zoom: Number(planner?.cover_zoom ?? 1),
      cover_offset_x: Number(planner?.cover_offset_x ?? 0),
      cover_offset_y: Number(planner?.cover_offset_y ?? 0),
      cover_logo_set_id: planner?.cover_logo_set_id || null,
      cover_logo_url: planner?.cover_logo_url || null,
      cover_logo_size: Number(planner?.cover_logo_size ?? 55),
      cover_logo_x: Number(planner?.cover_logo_x ?? 0),
      cover_logo_y: Number(planner?.cover_logo_y ?? 0),
      show_cover_title: planner?.show_cover_title !== false,
      placements: Array.isArray(planner?.placements) ? planner.placements : [],
    },
    cards: Array.isArray(cards) ? cards : [],
    artworks: (artworks || []).map(art => ({
      id: art.id,
      name: art.name,
      group: art.group || null,
      width: art.width || 630,
      height: art.height || 880,
      byte_size: art.byte_size || estimateDataUrlBytes(art.data_url),
      optimized: Boolean(art.optimized),
      data_url: art.data_url,
    })),
    referenced_artwork_count: usedArtworkIds.size,
  }
  return JSON.stringify(payload, null, 2)
}

export function parseBinderPlanFile(rawText) {
  let parsed
  try {
    parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText
  } catch {
    throw new Error('Could not parse binder file — make sure it is a valid .pokevault-binder.json file.')
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.planner) {
    throw new Error('Invalid binder plan file: missing planner data.')
  }
  if (parsed.format && parsed.format !== BINDER_PLAN_FORMAT) {
    throw new Error(`Unsupported file format "${parsed.format}". Expected a PokeVault binder plan file.`)
  }
  return normalizeLocalBinderState(parsed)
}

/**
 * Page-level helpers: insert a 2-page sheet, delete a 2-page sheet, or swap two pages.
 */
export function insertBinderPageSheet(planner, afterPage) {
  const currentPages = Number(planner.pages || 12)
  const insertAfter = Math.max(0, Math.min(currentPages, Number(afterPage) || 0))
  const nextPages = Math.min(200, currentPages + 2)
  if (nextPages === currentPages) return planner
  const nextPlacements = (planner.placements || []).map(item => (
    item.page > insertAfter ? { ...item, page: item.page + 2 } : item
  ))
  return { ...planner, pages: nextPages, placements: nextPlacements }
}

export function deleteBinderPageSheet(planner, startPage) {
  const currentPages = Number(planner.pages || 12)
  if (currentPages <= 2) return planner
  // Always remove a physical sheet (odd page N and its back N+1).
  const oddPage = startPage % 2 === 1 ? startPage : Math.max(1, startPage - 1)
  const clampedOdd = Math.max(1, Math.min(currentPages - 1, oddPage))
  const removed = new Set([clampedOdd, clampedOdd + 1])
  const nextPlacements = (planner.placements || [])
    .filter(item => {
      if (removed.has(item.page)) return false
      if (item.span_spread && removed.has(item.page + 1)) return false
      return true
    })
    .map(item => (item.page > clampedOdd + 1 ? { ...item, page: item.page - 2 } : item))
  return { ...planner, pages: currentPages - 2, placements: nextPlacements }
}

export function swapBinderPages(planner, pageA, pageB) {
  const pages = Number(planner.pages || 12)
  const a = Math.max(1, Math.min(pages, Number(pageA) || 1))
  const b = Math.max(1, Math.min(pages, Number(pageB) || 1))
  if (a === b) return planner
  const hasSpreadConflict = (planner.placements || []).some(item => (
    item.span_spread && (item.page === a || item.page + 1 === a || item.page === b || item.page + 1 === b)
  ))
  if (hasSpreadConflict) return null
  const nextPlacements = (planner.placements || []).map(item => {
    if (item.page === a) return { ...item, page: b }
    if (item.page === b) return { ...item, page: a }
    return item
  })
  return { ...planner, placements: nextPlacements }
}

export function triggerFileDownload(content, filename, mimeType = 'application/json;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Render the currently visible spread (or cover) as a clean PNG image on the client.
 */
export async function downloadBinderSpreadPng({
  planner,
  spreadIndex,
  ownershipByKey = new Map(),
  resolveArtworkUrl,
}) {
  const cols = Number(planner?.cols || 3)
  const rows = Number(planner?.rows || 3)
  const pages = Number(planner?.pages || 12)
  const spread = spreadPages(spreadIndex, pages)

  const cellW = 190
  const cellH = 265
  const gap = 12
  const pad = 24
  const headerH = 44
  const pageW = cols * cellW + (cols - 1) * gap + pad * 2
  const pageH = rows * cellH + (rows - 1) * gap + pad * 2 + 28
  const isCover = spread.kind === 'front-cover' || spread.kind === 'back-cover'
  const spineW = isCover ? 0 : 18
  const canvasW = isCover ? pageW + 48 : pageW * 2 + spineW + 48
  const canvasH = pageH + headerH + 36

  const canvas = document.createElement('canvas')
  canvas.width = canvasW
  canvas.height = canvasH
  const ctx = canvas.getContext('2d')

  // Background
  ctx.fillStyle = '#090d16'
  ctx.fillRect(0, 0, canvasW, canvasH)

  // Title bar
  ctx.fillStyle = '#f8fafc'
  ctx.font = 'bold 20px system-ui, -apple-system, sans-serif'
  const spreadTitle = spread.kind === 'front-cover'
    ? `${planner.name} — Front Cover`
    : spread.kind === 'back-cover'
      ? `${planner.name} — Back Cover`
      : spread.kind === 'first-page'
        ? `${planner.name} — Page 1`
        : spread.kind === 'last-page'
          ? `${planner.name} — Page ${pages}`
          : `${planner.name} — Pages ${spread.left} & ${spread.right}`
  ctx.fillText(spreadTitle, 24, 32)
  ctx.fillStyle = '#94a3b8'
  ctx.font = '13px system-ui, -apple-system, sans-serif'
  ctx.fillText(`${cols}×${rows} · ${pages} pages · PokeVault Binder Planner`, 24, 52)

  const originY = headerH + 20
  const occ = buildOccupancyMap(planner.placements || [], cols, rows, pages)

  const drawCover = async (x, y, isFront) => {
    if (isFront) {
      const coverUrl = planner.cover_artwork_id ? resolveArtworkUrl?.(planner.cover_artwork_id) : null
      const logoUrl = planner.cover_logo_url || null
      const [coverImage, logoImage] = await Promise.all([
        coverUrl ? loadImageElement(coverUrl).catch(() => null) : Promise.resolve(null),
        logoUrl ? loadImageElement(logoUrl).catch(() => null) : Promise.resolve(null),
      ])
      const coverCanvas = renderBinderCoverCanvas({
        planner,
        coverImage,
        logoImage,
        widthPx: pageW,
        heightPx: pageH,
        paintStyle: 'color',
      })
      ctx.drawImage(coverCanvas, x, y, pageW, pageH)
      const hasVisual = Boolean(coverImage || logoImage)
      if (!hasVisual || planner.show_cover_title !== false) {
        if (hasVisual) {
          ctx.fillStyle = 'rgba(0,0,0,0.52)'
          ctx.fillRect(x + 32, y + pageH / 2 - 54, pageW - 64, 108)
        }
        ctx.fillStyle = '#ffffff'
        ctx.textAlign = 'center'
        ctx.font = 'bold 28px system-ui, sans-serif'
        ctx.fillText(planner.name || 'My Binder', x + pageW / 2, y + pageH / 2)
        ctx.fillStyle = 'rgba(255,255,255,0.75)'
        ctx.font = '14px system-ui, sans-serif'
        ctx.fillText(`${cols}×${rows} · ${cols * rows * pages} Pockets`, x + pageW / 2, y + pageH / 2 + 28)
        ctx.textAlign = 'left'
      }
      return
    }
    ctx.fillStyle = planner.outer_color || '#1e293b'
    ctx.fillRect(x, y, pageW, pageH)
    ctx.fillStyle = 'rgba(0,0,0,0.45)'
    ctx.fillRect(x + 32, y + pageH / 2 - 54, pageW - 64, 108)
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.font = 'bold 28px system-ui, sans-serif'
    ctx.fillText(planner.name || 'My Binder', x + pageW / 2, y + pageH / 2)
    ctx.fillStyle = 'rgba(255,255,255,0.75)'
    ctx.font = '14px system-ui, sans-serif'
    ctx.fillText(`${cols}×${rows} · ${cols * rows * pages} Pockets`, x + pageW / 2, y + pageH / 2 + 28)
    ctx.textAlign = 'left'
  }

  const drawInsideCover = (x, y, label) => {
    ctx.fillStyle = planner.inside_color || '#0f172a'
    ctx.fillRect(x, y, pageW, pageH)
    ctx.strokeStyle = 'rgba(255,255,255,0.12)'
    ctx.strokeRect(x + 0.5, y + 0.5, pageW - 1, pageH - 1)
    ctx.fillStyle = 'rgba(255,255,255,0.5)'
    ctx.textAlign = 'center'
    ctx.font = 'bold 14px system-ui, sans-serif'
    ctx.fillText(label, x + pageW / 2, y + pageH / 2)
    ctx.textAlign = 'left'
  }

  const drawPage = async (x, y, pageNum) => {
    ctx.fillStyle = planner.inside_color || '#0f172a'
    ctx.fillRect(x, y, pageW, pageH)
    ctx.strokeStyle = 'rgba(255,255,255,0.12)'
    ctx.strokeRect(x + 0.5, y + 0.5, pageW - 1, pageH - 1)

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const px = x + pad + col * (cellW + gap)
        const py = y + pad + row * (cellH + gap)
        ctx.fillStyle = 'rgba(0,0,0,0.32)'
        ctx.fillRect(px, py, cellW, cellH)
        ctx.strokeStyle = 'rgba(255,255,255,0.16)'
        ctx.strokeRect(px + 0.5, py + 0.5, cellW - 1, cellH - 1)

        const entry = occ.get(cellKey(pageNum, row, col))
        const placement = entry?.placement
        if (!placement) continue

        if (placement.type === 'card') {
          const ownedInfo = ownershipByKey.get(placement.card_ref?.item_key)
          const imgUrl = ownedInfo?.image || placement.card_ref?.image
          if (imgUrl) {
            try {
              const img = await loadImageElement(imgUrl)
              const ratio = Math.min((cellW - 8) / img.naturalWidth, (cellH - 8) / img.naturalHeight)
              const dw = img.naturalWidth * ratio
              const dh = img.naturalHeight * ratio
              ctx.drawImage(img, px + (cellW - dw) / 2, py + (cellH - dh) / 2, dw, dh)
            } catch {
              ctx.fillStyle = '#cbd5e1'
              ctx.font = '12px system-ui, sans-serif'
              ctx.fillText(String(placement.card_ref?.name || 'Card').slice(0, 20), px + 8, py + cellH / 2)
            }
          }
        } else if (placement.type === 'artwork') {
          const artUrl = resolveArtworkUrl?.(placement.artwork_id)
          if (artUrl) {
            try {
              const img = await loadImageElement(artUrl)
              const spanCols = Math.max(1, Number(placement.span_cols || 1))
              const spanRows = Math.max(1, Number(placement.span_rows || 1))
              const tileW = img.naturalWidth / spanCols
              const tileH = img.naturalHeight / spanRows
              ctx.drawImage(
                img,
                entry.tileCol * tileW,
                entry.tileRow * tileH,
                tileW,
                tileH,
                px + 2,
                py + 2,
                cellW - 4,
                cellH - 4,
              )
            } catch { /* ignore broken art */ }
          }
        }
      }
    }

    ctx.fillStyle = 'rgba(255,255,255,0.65)'
    ctx.font = '12px system-ui, sans-serif'
    ctx.fillText(`Page ${pageNum}`, x + pad, y + pageH - 10)
  }

  if (spread.kind === 'front-cover') {
    await drawCover(24, originY, true)
  } else if (spread.kind === 'back-cover') {
    await drawCover(24, originY, false)
  } else {
    const leftX = 24
    const rightX = 24 + pageW + spineW
    if (spread.left) await drawPage(leftX, originY, spread.left)
    else drawInsideCover(leftX, originY, 'INSIDE FRONT COVER')

    ctx.fillStyle = '#020617'
    ctx.fillRect(24 + pageW, originY, spineW, pageH)

    if (spread.right) await drawPage(rightX, originY, spread.right)
    else drawInsideCover(rightX, originY, 'INSIDE BACK COVER')
  }

  const slug = String(planner?.name || 'binder-plan').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'binder-plan'
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('Could not generate PNG image.')
  triggerFileDownload(blob, `${slug}-spread-${spreadIndex}.png`, 'image/png')
}

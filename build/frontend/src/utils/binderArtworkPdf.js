/**
 * Export placed Binder Planner artworks as 63x88mm print-ready card tiles in PDF,
 * reusing the exact paper layouts and actual-size geometry from Proxy Generator.
 */

import { proxyLayout } from './proxyCards'
import { getPlacementCells } from './binderPlannerGrid'

const TILE_PX_W = 744 // 63mm at 300 DPI
const TILE_PX_H = 1039 // 88mm at 300 DPI
const CARD_CORNER_MM = 3 // Standard Pokémon TCG 3mm rounded corner radius on 63x88mm card
const CARD_CORNER_PX = Math.round((CARD_CORNER_MM / 63) * TILE_PX_W)

function roundedCardPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  ctx.lineTo(x + radius, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
  ctx.closePath()
}

function loadImage(url, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'))
    const img = new Image()
    img.crossOrigin = 'anonymous'
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'))
    signal?.addEventListener('abort', onAbort, { once: true })
    img.onload = () => {
      signal?.removeEventListener('abort', onAbort)
      resolve(img)
    }
    img.onerror = () => {
      signal?.removeEventListener('abort', onAbort)
      reject(new Error(`Could not load artwork image: ${url}`))
    }
    img.src = url
  })
}

export function renderCompositeArtwork(image, placement) {
  const spanCols = Math.max(1, Number(placement.span_cols || 1))
  const spanRows = Math.max(1, Number(placement.span_rows || 1))
  const zoom = Math.max(0.2, Math.min(5, Number(placement.zoom ?? 1)))
  const offsetX = Number(placement.offset_x ?? 0)
  const offsetY = Number(placement.offset_y ?? 0)

  const compW = TILE_PX_W * spanCols
  const compH = TILE_PX_H * spanRows
  const canvas = document.createElement('canvas')
  canvas.width = compW
  canvas.height = compH
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#0f172a'
  ctx.fillRect(0, 0, compW, compH)

  // Match unclipped cover baseline + translate(offsetX%, offsetY%) scale(zoom) around composite center.
  const imgRatio = image.naturalWidth / Math.max(1, image.naturalHeight)
  const boxRatio = compW / compH
  let drawW = compW
  let drawH = compH
  if (imgRatio >= boxRatio) {
    drawH = compH
    drawW = compH * imgRatio
  } else {
    drawW = compW
    drawH = compW / imgRatio
  }

  ctx.save()
  ctx.translate(compW / 2 + (offsetX / 100) * compW, compH / 2 + (offsetY / 100) * compH)
  ctx.scale(zoom, zoom)
  ctx.drawImage(image, -drawW / 2, -drawH / 2, drawW, drawH)
  ctx.restore()
  return canvas
}

export function artworkPdfFilename(binderName = 'binder-artwork') {
  const slug = String(binderName || 'binder-artwork')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'binder-artwork'
  return `${slug}-artwork-cards.pdf`
}

export async function downloadBinderArtworkPdf({
  planner,
  paper = 'a4',
  cutLines = true,
  signal,
  onProgress,
  resolveArtworkUrl,
}) {
  const artworks = (planner?.placements || []).filter(item => item.type === 'artwork')
  if (!artworks.length) throw new Error('Add at least one artwork to the binder before exporting.')
  signal?.throwIfAborted()

  const layout = proxyLayout(paper, 'standard') // Exact 63x88mm Pokémon card dimensions
  const { jsPDF } = await import('jspdf')
  signal?.throwIfAborted()

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: layout.paper, compress: true })
  pdf.setProperties({
    title: `${planner.name || 'Binder'} artwork cards`,
    subject: 'Print at 100% / actual size (63x88mm Pokémon card tiles)',
    creator: 'PokeVault Binder Planner',
  })

  const tileCanvas = document.createElement('canvas')
  tileCanvas.width = TILE_PX_W
  tileCanvas.height = TILE_PX_H
  const tileCtx = tileCanvas.getContext('2d')

  const imageCache = new Map()
  let completed = 0
  let totalTiles = 0
  for (const art of artworks) {
    totalTiles += Math.max(1, Number(art.span_cols || 1)) * Math.max(1, Number(art.span_rows || 1))
  }

  for (const placement of artworks) {
    signal?.throwIfAborted()
    const url = resolveArtworkUrl
      ? resolveArtworkUrl(placement.artwork_id)
      : `/api/binder-planner/artworks/${encodeURIComponent(placement.artwork_id)}/image`
    if (!url) continue
    let image = imageCache.get(url)
    if (!image) {
      image = await loadImage(url, signal)
      imageCache.set(url, image)
    }
    const composite = renderCompositeArtwork(image, placement)
    const cells = getPlacementCells(placement, planner.cols, planner.rows, planner.pages) || []

    for (const cell of cells) {
      signal?.throwIfAborted()
      await new Promise(resolve => setTimeout(resolve, 0))
      // Fill paper background outside rounded card corners so JPEG tile has clean 3mm card corners
      tileCtx.fillStyle = '#ffffff'
      tileCtx.fillRect(0, 0, TILE_PX_W, TILE_PX_H)
      tileCtx.save()
      roundedCardPath(tileCtx, 0, 0, TILE_PX_W, TILE_PX_H, CARD_CORNER_PX)
      tileCtx.clip()
      tileCtx.drawImage(
        composite,
        cell.tileCol * TILE_PX_W,
        cell.tileRow * TILE_PX_H,
        TILE_PX_W,
        TILE_PX_H,
        0,
        0,
        TILE_PX_W,
        TILE_PX_H,
      )
      tileCtx.restore()

      const jpeg = tileCanvas.toDataURL('image/jpeg', 0.94)
      if (completed > 0 && completed % layout.perPage === 0) pdf.addPage()
      const slot = completed % layout.perPage
      const x = layout.offsetX + (slot % layout.columns) * layout.width
      const y = layout.offsetY + Math.floor(slot / layout.columns) * layout.height
      pdf.addImage(jpeg, 'JPEG', x, y, layout.width, layout.height)
      if (cutLines) {
        pdf.setDrawColor(160, 160, 160)
        pdf.setLineWidth(0.2)
        pdf.roundedRect(x, y, layout.width, layout.height, CARD_CORNER_MM, CARD_CORNER_MM)
      }
      completed += 1
      onProgress?.({ completed, total: totalTiles })
    }
  }

  signal?.throwIfAborted()
  pdf.save(artworkPdfFilename(planner.name))
  return { count: completed }
}

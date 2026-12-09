/**
 * Export placed Binder Planner artworks as 63x88mm print-ready card tiles in PDF,
 * reusing the exact paper layouts and actual-size geometry from Proxy Generator.
 */

import { proxyLayout } from './proxyCards'
import { getPlacementCells } from './binderPlannerGrid'

const TILE_PX_W = 744 // 63mm at 300 DPI
const TILE_PX_H = 1039 // 88mm at 300 DPI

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

function renderCompositeArtwork(image, placement) {
  const spanCols = Math.max(1, Number(placement.span_cols || 1))
  const spanRows = Math.max(1, Number(placement.span_rows || 1))
  const zoom = Math.max(0.5, Math.min(5, Number(placement.zoom ?? 1)))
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

  // Match CSS `object-fit: cover` + `translate(offsetX%, offsetY%) scale(zoom)` from center.
  const imgRatio = image.naturalWidth / Math.max(1, image.naturalHeight)
  const boxRatio = compW / compH
  let drawW = compW
  let drawH = compH
  if (imgRatio > boxRatio) {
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
  slotLabels = true,
  signal,
  onProgress,
}) {
  const artworks = (planner?.placements || []).filter(item => item.type === 'artwork')
  if (!artworks.length) throw new Error('Add at least one artwork to the binder before exporting.')
  signal?.throwIfAborted()

  const layout = proxyLayout(paper)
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
    const url = `/api/binder-planner/artworks/${encodeURIComponent(placement.artwork_id)}/image`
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
      tileCtx.clearRect(0, 0, TILE_PX_W, TILE_PX_H)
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
      if (slotLabels) {
        const label = `P${cell.page} · R${cell.row + 1}C${cell.col + 1}`
        tileCtx.fillStyle = 'rgba(0, 0, 0, 0.55)'
        tileCtx.fillRect(14, TILE_PX_H - 42, 185, 28)
        tileCtx.fillStyle = '#ffffff'
        tileCtx.font = 'bold 18px sans-serif'
        tileCtx.fillText(label, 22, TILE_PX_H - 22)
      }

      const jpeg = tileCanvas.toDataURL('image/jpeg', 0.94)
      if (completed > 0 && completed % layout.perPage === 0) pdf.addPage()
      const slot = completed % layout.perPage
      const x = layout.offsetX + (slot % layout.columns) * layout.width
      const y = layout.offsetY + Math.floor(slot / layout.columns) * layout.height
      pdf.addImage(jpeg, 'JPEG', x, y, layout.width, layout.height)
      if (cutLines) {
        pdf.setDrawColor(160, 160, 160)
        pdf.setLineWidth(0.2)
        pdf.rect(x, y, layout.width, layout.height)
      }
      completed += 1
      onProgress?.({ completed, total: totalTiles })
    }
  }

  signal?.throwIfAborted()
  pdf.save(artworkPdfFilename(planner.name))
  return { count: completed }
}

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

// ---------------------------------------------------------------------------
// Front Cover PDF Export (Full Color / Light Trace / Outline Trace for Painting)
// ---------------------------------------------------------------------------

const COVER_PAPER_MM = {
  a4: { widthMm: 210, heightMm: 297, format: 'a4', label: 'A4 (210 × 297 mm)' },
  letter: { widthMm: 215.9, heightMm: 279.4, format: 'letter', label: 'US Letter (215.9 × 279.4 mm)' },
}

const COVER_PRINT_MARGIN_MM = 10

export function getDefaultCoverPhysicalSizeMm(cols = 3, rows = 3) {
  const key = `${cols}x${rows}`
  const presets = {
    '2x2': { widthMm: 165, heightMm: 215 },
    '3x3': { widthMm: 240, heightMm: 305 },
    '4x3': { widthMm: 305, heightMm: 310 },
    '4x4': { widthMm: 325, heightMm: 405 },
  }
  if (presets[key]) return presets[key]
  return {
    widthMm: Math.max(120, Math.min(450, Math.round(cols * 68 + 36))),
    heightMm: Math.max(150, Math.min(500, Math.round(rows * 97 + 14))),
  }
}

function buildOrientedCoverPlan(wMm, hMm, spec, orientation, scaleMode, overlapMm) {
  const isLandscape = orientation === 'landscape'
  const pageWidthMm = isLandscape ? spec.heightMm : spec.widthMm
  const pageHeightMm = isLandscape ? spec.widthMm : spec.heightMm
  const printableW = pageWidthMm - COVER_PRINT_MARGIN_MM * 2
  const printableH = pageHeightMm - COVER_PRINT_MARGIN_MM * 2 - 8 // Reserve footer note strip

  if (scaleMode === 'fit' || (wMm <= printableW + 0.1 && hMm <= printableH + 0.1)) {
    const scale = Math.min(1, printableW / wMm, printableH / hMm)
    const drawW = Number((wMm * scale).toFixed(2))
    const drawH = Number((hMm * scale).toFixed(2))
    return {
      paper: spec,
      orientation,
      pageWidthMm,
      pageHeightMm,
      coverWidthMm: wMm,
      coverHeightMm: hMm,
      scaleMode: scale < 0.999 ? 'fit' : 'actual',
      fitScale: scale,
      overlapMm: 0,
      cols: 1,
      rows: 1,
      pages: [
        {
          row: 0,
          col: 0,
          srcXFrac: 0,
          srcYFrac: 0,
          srcWFrac: 1,
          srcHFrac: 1,
          drawXMm: Number(((pageWidthMm - drawW) / 2).toFixed(2)),
          drawYMm: Number(((pageHeightMm - drawH) / 2 - 2).toFixed(2)),
          drawWMm: drawW,
          drawHMm: drawH,
          overlapTopMm: 0,
          overlapBottomMm: 0,
          overlapLeftMm: 0,
          overlapRightMm: 0,
        },
      ],
    }
  }

  const ov = Math.max(0, Math.min(20, Number(overlapMm) || 0))
  const tileCols = wMm <= printableW + 0.1 ? 1 : Math.max(2, Math.ceil((wMm - ov) / Math.max(20, printableW - ov)))
  const tileRows = hMm <= printableH + 0.1 ? 1 : Math.max(2, Math.ceil((hMm - ov) / Math.max(20, printableH - ov)))

  const ovX = tileCols > 1 ? ov : 0
  const ovY = tileRows > 1 ? ov : 0
  const sliceWMm = (wMm + (tileCols - 1) * ovX) / tileCols
  const sliceHMm = (hMm + (tileRows - 1) * ovY) / tileRows
  const strideX = sliceWMm - ovX
  const strideY = sliceHMm - ovY

  const pages = []
  for (let r = 0; r < tileRows; r++) {
    const yStartMm = r * strideY
    const yEndMm = r === tileRows - 1 ? hMm : yStartMm + sliceHMm
    const actualSliceHMm = yEndMm - yStartMm
    for (let c = 0; c < tileCols; c++) {
      const xStartMm = c * strideX
      const xEndMm = c === tileCols - 1 ? wMm : xStartMm + sliceWMm
      const actualSliceWMm = xEndMm - xStartMm
      pages.push({
        row: r,
        col: c,
        srcXFrac: xStartMm / wMm,
        srcYFrac: yStartMm / hMm,
        srcWFrac: actualSliceWMm / wMm,
        srcHFrac: actualSliceHMm / hMm,
        drawXMm: Number(((pageWidthMm - actualSliceWMm) / 2).toFixed(2)),
        drawYMm: Number(((pageHeightMm - actualSliceHMm) / 2 - 2).toFixed(2)),
        drawWMm: Number(actualSliceWMm.toFixed(2)),
        drawHMm: Number(actualSliceHMm.toFixed(2)),
        overlapTopMm: r > 0 ? ovY : 0,
        overlapBottomMm: r < tileRows - 1 ? ovY : 0,
        overlapLeftMm: c > 0 ? ovX : 0,
        overlapRightMm: c < tileCols - 1 ? ovX : 0,
      })
    }
  }
  return {
    paper: spec,
    orientation,
    pageWidthMm,
    pageHeightMm,
    coverWidthMm: wMm,
    coverHeightMm: hMm,
    scaleMode: 'actual',
    fitScale: 1,
    overlapMm: (tileCols > 1 || tileRows > 1) ? ov : 0,
    cols: tileCols,
    rows: tileRows,
    pages,
  }
}

export function planCoverPdfTiles(coverWidthMm, coverHeightMm, paper = 'a4', scaleMode = 'fit', options = {}) {
  const spec = COVER_PAPER_MM[paper] || COVER_PAPER_MM.a4
  const wMm = Math.max(80, Math.min(600, Number(coverWidthMm) || 240))
  const hMm = Math.max(80, Math.min(600, Number(coverHeightMm) || 305))
  const requestedOrientation = ['auto', 'portrait', 'landscape'].includes(options?.orientation) ? options.orientation : 'auto'
  const overlapMm = options?.overlapMm ?? 0

  if (requestedOrientation === 'portrait' || requestedOrientation === 'landscape') {
    return buildOrientedCoverPlan(wMm, hMm, spec, requestedOrientation, scaleMode, overlapMm)
  }

  const portraitPlan = buildOrientedCoverPlan(wMm, hMm, spec, 'portrait', scaleMode, overlapMm)
  const landscapePlan = buildOrientedCoverPlan(wMm, hMm, spec, 'landscape', scaleMode, overlapMm)

  if (scaleMode === 'fit') {
    // Match cover aspect ratio / maximize printed size on 1 page (ties stay portrait)
    return landscapePlan.fitScale > portraitPlan.fitScale + 0.001 ? landscapePlan : portraitPlan
  }

  // 1:1 Actual Size: pick fewest pages, then fewest seams, then match cover aspect ratio
  if (landscapePlan.pages.length !== portraitPlan.pages.length) {
    return landscapePlan.pages.length < portraitPlan.pages.length ? landscapePlan : portraitPlan
  }
  const landscapeSeams = (landscapePlan.cols - 1) + (landscapePlan.rows - 1)
  const portraitSeams = (portraitPlan.cols - 1) + (portraitPlan.rows - 1)
  if (landscapeSeams !== portraitSeams) {
    return landscapeSeams < portraitSeams ? landscapePlan : portraitPlan
  }
  return wMm > hMm ? landscapePlan : portraitPlan
}

function applySobelOutlineFilter(ctx, width, height) {
  const imgData = ctx.getImageData(0, 0, width, height)
  const src = imgData.data
  const gray = new Float32Array(width * height)
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = 0.299 * src[p] + 0.587 * src[p + 1] + 0.114 * src[p + 2]
  }
  const out = ctx.createImageData(width, height)
  const dst = out.data
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        dst[idx] = 255
        dst[idx + 1] = 255
        dst[idx + 2] = 255
        dst[idx + 3] = 255
        continue
      }
      const tl = gray[(y - 1) * width + (x - 1)]
      const t = gray[(y - 1) * width + x]
      const tr = gray[(y - 1) * width + (x + 1)]
      const l = gray[y * width + (x - 1)]
      const r = gray[y * width + (x + 1)]
      const bl = gray[(y + 1) * width + (x - 1)]
      const b = gray[(y + 1) * width + x]
      const br = gray[(y + 1) * width + (x + 1)]
      const gx = -tl - 2 * l - bl + tr + 2 * r + br
      const gy = -tl - 2 * t - tr + bl + 2 * b + br
      const mag = Math.min(255, Math.sqrt(gx * gx + gy * gy) * 1.15)
      const val = mag < 28 ? 255 : Math.max(0, Math.round(255 - mag))
      dst[idx] = val
      dst[idx + 1] = val
      dst[idx + 2] = val
      dst[idx + 3] = 255
    }
  }
  ctx.putImageData(out, 0, 0)
}

export function renderBinderCoverCanvas({
  planner,
  coverImage = null,
  logoImage = null,
  widthPx = 1400,
  heightPx = 1800,
  paintStyle = 'color',
}) {
  const canvas = document.createElement('canvas')
  canvas.width = widthPx
  canvas.height = heightPx
  const ctx = canvas.getContext('2d')

  const isLightTrace = paintStyle === 'light'
  const isOutline = paintStyle === 'outline'
  ctx.fillStyle = (isLightTrace || isOutline) ? '#ffffff' : (planner?.outer_color || '#1e293b')
  ctx.fillRect(0, 0, widthPx, heightPx)

  const coverZoom = Math.max(0.2, Math.min(5, Number(planner?.cover_zoom ?? 1)))
  const coverOffsetX = Math.max(-100, Math.min(100, Number(planner?.cover_offset_x ?? 0)))
  const coverOffsetY = Math.max(-100, Math.min(100, Number(planner?.cover_offset_y ?? 0)))

  if (coverImage && coverImage.naturalWidth > 0) {
    const imgRatio = coverImage.naturalWidth / Math.max(1, coverImage.naturalHeight)
    const boxRatio = widthPx / heightPx
    let drawW = widthPx
    let drawH = heightPx
    if (imgRatio >= boxRatio) {
      drawH = heightPx
      drawW = heightPx * imgRatio
    } else {
      drawW = widthPx
      drawH = widthPx / imgRatio
    }
    ctx.save()
    if (isLightTrace) ctx.globalAlpha = 0.42
    ctx.translate(widthPx / 2 + (coverOffsetX / 100) * widthPx, heightPx / 2 + (coverOffsetY / 100) * heightPx)
    ctx.scale(coverZoom, coverZoom)
    ctx.drawImage(coverImage, -drawW / 2, -drawH / 2, drawW, drawH)
    ctx.restore()
  }

  if (logoImage && logoImage.naturalWidth > 0) {
    const logoSizePct = Math.max(10, Math.min(100, Number(planner?.cover_logo_size ?? 55)))
    const logoX = Math.max(-50, Math.min(50, Number(planner?.cover_logo_x ?? 0)))
    const logoY = Math.max(-50, Math.min(50, Number(planner?.cover_logo_y ?? 0)))
    const maxW = (logoSizePct / 100) * widthPx
    const maxH = heightPx * 0.82
    const scale = Math.min(maxW / logoImage.naturalWidth, maxH / logoImage.naturalHeight)
    const dw = logoImage.naturalWidth * scale
    const dh = logoImage.naturalHeight * scale
    const cx = widthPx / 2 + (logoX / 100) * widthPx
    const cy = heightPx / 2 + (logoY / 100) * heightPx
    ctx.save()
    if (isLightTrace) ctx.globalAlpha = 0.55
    ctx.drawImage(logoImage, cx - dw / 2, cy - dh / 2, dw, dh)
    ctx.restore()
  }

  if (isOutline) {
    applySobelOutlineFilter(ctx, widthPx, heightPx)
  }

  return canvas
}

export function coverPdfFilename(binderName = 'binder-cover', paintStyle = 'color') {
  const slug = String(binderName || 'binder-cover')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'binder-cover'
  const suffix = paintStyle === 'outline' ? '-paint-outline' : paintStyle === 'light' ? '-paint-trace' : '-cover'
  return `${slug}${suffix}.pdf`
}

function drawAlignmentCrosshair(pdf, cx, cy, arm = 2) {
  pdf.line(cx - arm, cy, cx + arm, cy)
  pdf.line(cx, cy - arm, cx, cy + arm)
}

export async function downloadBinderCoverPdf({
  planner,
  paper = 'a4',
  scaleMode = 'fit',
  orientation = 'auto',
  overlapMm = 0,
  coverWidthMm,
  coverHeightMm,
  paintStyle = 'color',
  cutLines = true,
  resolveArtworkUrl,
  signal,
}) {
  if (!planner) throw new Error('No binder planner selected.')
  signal?.throwIfAborted()

  const defaults = getDefaultCoverPhysicalSizeMm(planner.cols, planner.rows)
  const plan = planCoverPdfTiles(
    coverWidthMm ?? defaults.widthMm,
    coverHeightMm ?? defaults.heightMm,
    paper,
    scaleMode,
    { orientation, overlapMm },
  )

  const coverUrl = planner.cover_artwork_id
    ? (resolveArtworkUrl ? resolveArtworkUrl(planner.cover_artwork_id) : `/api/binder-planner/artworks/${encodeURIComponent(planner.cover_artwork_id)}/image`)
    : null
  const logoUrl = planner.cover_logo_url || null

  const [coverImage, logoImage] = await Promise.all([
    coverUrl ? loadImage(coverUrl, signal) : Promise.resolve(null),
    logoUrl ? loadImage(logoUrl, signal) : Promise.resolve(null),
  ])
  signal?.throwIfAborted()

  // High-resolution render (max ~2400px on longest side so 1:1 tiled prints stay crisp while fast in browser)
  const targetMaxPx = paintStyle === 'outline' ? 1600 : 2400
  const aspect = plan.coverWidthMm / Math.max(1, plan.coverHeightMm)
  const renderW = aspect >= 1 ? targetMaxPx : Math.max(400, Math.round(targetMaxPx * aspect))
  const renderH = aspect >= 1 ? Math.max(400, Math.round(targetMaxPx / aspect)) : targetMaxPx

  const masterCanvas = renderBinderCoverCanvas({
    planner,
    coverImage,
    logoImage,
    widthPx: renderW,
    heightPx: renderH,
    paintStyle,
  })

  const { jsPDF } = await import('jspdf')
  signal?.throwIfAborted()

  const pdf = new jsPDF({ orientation: plan.orientation, unit: 'mm', format: plan.paper.format, compress: true })
  pdf.setProperties({
    title: `${planner.name || 'Binder'} Front Cover`,
    subject: 'PokeVault Binder Cover Painting Template — print at 100% / Actual Size',
    creator: 'PokeVault Binder Planner',
  })

  const sliceCanvas = document.createElement('canvas')
  const sliceCtx = sliceCanvas.getContext('2d')

  plan.pages.forEach((tile, idx) => {
    if (idx > 0) pdf.addPage(plan.paper.format, plan.orientation)
    const sx = Math.round(tile.srcXFrac * renderW)
    const sy = Math.round(tile.srcYFrac * renderH)
    const sw = Math.max(1, Math.round(tile.srcWFrac * renderW))
    const sh = Math.max(1, Math.round(tile.srcHFrac * renderH))
    sliceCanvas.width = sw
    sliceCanvas.height = sh
    sliceCtx.fillStyle = '#ffffff'
    sliceCtx.fillRect(0, 0, sw, sh)
    sliceCtx.drawImage(masterCanvas, sx, sy, sw, sh, 0, 0, sw, sh)

    const imgData = sliceCanvas.toDataURL('image/jpeg', 0.94)
    pdf.addImage(imgData, 'JPEG', tile.drawXMm, tile.drawYMm, tile.drawWMm, tile.drawHMm)

    if (cutLines) {
      pdf.setDrawColor(120, 128, 140)
      pdf.setLineWidth(0.25)
      pdf.setLineDashPattern?.([2.4, 1.8], 0)
      pdf.rect(tile.drawXMm, tile.drawYMm, tile.drawWMm, tile.drawHMm)

      // Draw seam alignment guides & crosshairs for any shared overlap edges
      const hasOverlap = tile.overlapTopMm > 0 || tile.overlapBottomMm > 0 || tile.overlapLeftMm > 0 || tile.overlapRightMm > 0
      if (hasOverlap) {
        pdf.setDrawColor(210, 75, 75)
        pdf.setLineWidth(0.2)
        pdf.setLineDashPattern?.([1.2, 1.2], 0)
        if (tile.overlapBottomMm > 0) {
          const seamY = tile.drawYMm + tile.drawHMm - tile.overlapBottomMm
          pdf.line(tile.drawXMm, seamY, tile.drawXMm + tile.drawWMm, seamY)
          pdf.setLineDashPattern?.([], 0)
          drawAlignmentCrosshair(pdf, tile.drawXMm - 3.5, seamY)
          drawAlignmentCrosshair(pdf, tile.drawXMm + tile.drawWMm + 3.5, seamY)
          pdf.setLineDashPattern?.([1.2, 1.2], 0)
        }
        if (tile.overlapTopMm > 0) {
          const seamY = tile.drawYMm + tile.overlapTopMm
          pdf.line(tile.drawXMm, seamY, tile.drawXMm + tile.drawWMm, seamY)
          pdf.setLineDashPattern?.([], 0)
          drawAlignmentCrosshair(pdf, tile.drawXMm - 3.5, seamY)
          drawAlignmentCrosshair(pdf, tile.drawXMm + tile.drawWMm + 3.5, seamY)
          pdf.setLineDashPattern?.([1.2, 1.2], 0)
        }
        if (tile.overlapRightMm > 0) {
          const seamX = tile.drawXMm + tile.drawWMm - tile.overlapRightMm
          pdf.line(seamX, tile.drawYMm, seamX, tile.drawYMm + tile.drawHMm)
          pdf.setLineDashPattern?.([], 0)
          drawAlignmentCrosshair(pdf, seamX, tile.drawYMm - 3.5)
          drawAlignmentCrosshair(pdf, seamX, tile.drawYMm + tile.drawHMm + 3.5)
          pdf.setLineDashPattern?.([1.2, 1.2], 0)
        }
        if (tile.overlapLeftMm > 0) {
          const seamX = tile.drawXMm + tile.overlapLeftMm
          pdf.line(seamX, tile.drawYMm, seamX, tile.drawYMm + tile.drawHMm)
          pdf.setLineDashPattern?.([], 0)
          drawAlignmentCrosshair(pdf, seamX, tile.drawYMm - 3.5)
          drawAlignmentCrosshair(pdf, seamX, tile.drawYMm + tile.drawHMm + 3.5)
        }
      }
      pdf.setLineDashPattern?.([], 0)
    }

    pdf.setFontSize(7.5)
    pdf.setTextColor(100, 110, 125)
    const orientationLabel = plan.orientation === 'landscape' ? 'Landscape' : 'Portrait'
    const tileTag = plan.pages.length > 1 ? ` · Tile Row ${tile.row + 1}/${plan.rows}, Col ${tile.col + 1}/${plan.cols}` : ''
    const overlapTag = plan.overlapMm > 0 ? ` · ${plan.overlapMm} mm overlap` : ''
    const modeTag = plan.scaleMode === 'actual' ? '1:1 Actual Size' : 'Fit to Page'
    pdf.text(
      `PokeVault Binder Cover · ${plan.coverWidthMm} × ${plan.coverHeightMm} mm (${modeTag} · ${orientationLabel}${tileTag}${overlapTag}) · Print at 100% scale`,
      plan.pageWidthMm / 2,
      plan.pageHeightMm - 5,
      { align: 'center' },
    )
  })

  signal?.throwIfAborted()
  pdf.save(coverPdfFilename(planner.name, paintStyle))
  return {
    pages: plan.pages.length,
    cols: plan.cols,
    rows: plan.rows,
    orientation: plan.orientation,
    overlapMm: plan.overlapMm,
    widthMm: plan.coverWidthMm,
    heightMm: plan.coverHeightMm,
  }
}

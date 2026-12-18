import { MAX_PROXY_CARDS, mirroredBackSlot, proxyFilename } from './proxyCards'
import { drawCardBack, drawProxy, loadCardBackImage, proxyArtwork } from './proxyCanvas'

function drawCornerCropMarks(pdf, x, y, width, height, gutter = 2) {
  const tick = gutter > 0 ? 2.2 : 1.6
  const gap = gutter > 0 ? 0.35 : 0
  pdf.setDrawColor(100, 100, 100)
  pdf.setLineWidth(0.2)
  // Top-left
  pdf.line(x - gap - tick, y, x - gap, y)
  pdf.line(x, y - gap - tick, x, y - gap)
  // Top-right
  pdf.line(x + width + gap, y, x + width + gap + tick, y)
  pdf.line(x + width, y - gap - tick, x + width, y - gap)
  // Bottom-left
  pdf.line(x - gap - tick, y + height, x - gap, y + height)
  pdf.line(x, y + height + gap, x, y + height + gap + tick)
  // Bottom-right
  pdf.line(x + width + gap, y + height, x + width + gap + tick, y + height)
  pdf.line(x + width, y + height + gap, x + width, y + height + gap + tick)
}

export async function downloadProxyPdf({
  selection,
  layout,
  artwork,
  fullLayout = 'edge',
  showOverlayPill = true,
  showProxyTag = true,
  tone = 'normal',
  cutGuides = layout?.cutGuides || 'dashed',
  includeBacks = false,
  name,
  signal,
  onProgress,
}) {
  if (!selection.count || selection.count > MAX_PROXY_CARDS) throw new Error(`Choose between 1 and ${MAX_PROXY_CARDS} proxies`)
  signal.throwIfAborted()
  const { jsPDF } = await import('jspdf')
  signal.throwIfAborted()
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: layout.paper, compress: true })
  pdf.setProperties({ title: `${name} proxies`, subject: 'Print at 100% / actual size', creator: 'Pokémon Collection' })
  const canvas = document.createElement('canvas')
  const images = new Map()
  const gutter = Number(layout.gutter || 0)
  const useCropMarks = cutGuides === 'crop'
  let cardBackJpeg = null
  if (includeBacks) {
    const backImage = await loadCardBackImage(signal)
    signal.throwIfAborted()
    drawCardBack(canvas, layout, backImage, { tone })
    cardBackJpeg = canvas.toDataURL('image/jpeg', 0.92)
  }

  const flushBackPage = (slots) => {
    if (!includeBacks || !cardBackJpeg || !slots.length) return
    pdf.addPage()
    for (const slot of slots) {
      const { row, col } = mirroredBackSlot(slot, layout.columns)
      const x = layout.offsetX + col * (layout.width + gutter)
      const y = layout.offsetY + row * (layout.height + gutter)
      pdf.addImage(cardBackJpeg, 'JPEG', x, y, layout.width, layout.height, 'proxy-card-back')
      if (useCropMarks) drawCornerCropMarks(pdf, x, y, layout.width, layout.height, gutter)
    }
  }

  let completed = 0
  let fallbacks = 0
  let pageSlots = []
  for (const [index, group] of selection.groups.entries()) {
    signal.throwIfAborted()
    onProgress?.({ completed, name: group.entry.card.name })
    // Yield between cards so progress and cancellation stay responsive on large sets.
    await new Promise(resolve => setTimeout(resolve, 0))
    const { image, fallback } = await proxyArtwork(group.entry, artwork, signal, images)
    signal.throwIfAborted()
    if (fallback) fallbacks += group.copies
    drawProxy(canvas, group.entry, layout, image, fallback ? 'minimal' : artwork, {
      tone,
      cutGuides,
      fullLayout,
      showOverlayPill,
      showProxyTag,
    })
    const jpeg = canvas.toDataURL('image/jpeg', 0.94)
    for (let copy = 0; copy < group.copies; copy++) {
      if (completed && completed % layout.perPage === 0) {
        flushBackPage(pageSlots)
        pageSlots = []
        pdf.addPage()
      }
      const slot = completed % layout.perPage
      const col = slot % layout.columns
      const row = Math.floor(slot / layout.columns)
      const x = layout.offsetX + col * (layout.width + gutter)
      const y = layout.offsetY + row * (layout.height + gutter)
      pdf.addImage(jpeg, 'JPEG', x, y, layout.width, layout.height, `proxy-${index}`)
      if (useCropMarks) drawCornerCropMarks(pdf, x, y, layout.width, layout.height, gutter)
      pageSlots.push(slot)
      completed++
    }
    onProgress?.({ completed, name: group.entry.card.name })
  }
  flushBackPage(pageSlots)
  signal.throwIfAborted()
  pdf.save(proxyFilename(name))
  return { count: completed, fallbacks }
}

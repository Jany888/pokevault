import { MAX_PROXY_CARDS, proxyFilename } from './proxyCards'
import { drawProxy, proxyArtwork } from './proxyCanvas'

export async function downloadProxyPdf({ selection, layout, artwork, name, signal, onProgress }) {
  if (!selection.count || selection.count > MAX_PROXY_CARDS) throw new Error(`Choose between 1 and ${MAX_PROXY_CARDS} proxies`)
  signal.throwIfAborted()
  const { jsPDF } = await import('jspdf')
  signal.throwIfAborted()
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: layout.paper, compress: true })
  pdf.setProperties({ title: `${name} proxies`, subject: 'Print at 100% / actual size', creator: 'Pokémon Collection' })
  const canvas = document.createElement('canvas')
  const images = new Map()
  let completed = 0
  let fallbacks = 0
  for (const [index, group] of selection.groups.entries()) {
    signal.throwIfAborted()
    onProgress?.({ completed, name: group.entry.card.name })
    // Yield between cards so progress and cancellation stay responsive on large sets.
    await new Promise(resolve => setTimeout(resolve, 0))
    const { image, fallback } = await proxyArtwork(group.entry, artwork, signal, images)
    signal.throwIfAborted()
    if (fallback) fallbacks += group.copies
    drawProxy(canvas, group.entry, layout, image, fallback ? 'minimal' : artwork)
    const jpeg = canvas.toDataURL('image/jpeg', 0.94)
    for (let copy = 0; copy < group.copies; copy++) {
      if (completed && completed % layout.perPage === 0) pdf.addPage()
      const slot = completed % layout.perPage
      const x = layout.offsetX + (slot % layout.columns) * layout.width
      const y = layout.offsetY + Math.floor(slot / layout.columns) * layout.height
      pdf.addImage(jpeg, 'JPEG', x, y, layout.width, layout.height, `proxy-${index}`)
      completed++
    }
    onProgress?.({ completed, name: group.entry.card.name })
  }
  signal.throwIfAborted()
  pdf.save(proxyFilename(name))
  return { count: completed, fallbacks }
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ZoomIn } from 'lucide-react'
import { proxyLabels, proxyPreviewPage } from '../../utils/proxyCards'
import { drawProxy, proxyArtwork } from '../../utils/proxyCanvas'
import Pagination from '../ui/Pagination'

export default function ProxyPreviewGallery({
  selection,
  layout,
  artwork,
  fullLayout = 'edge',
  showOverlayPill = true,
  showProxyTag = true,
  tone = 'normal',
  cutGuides = 'dashed',
  onEnlarge,
}) {
  const [page, setPage] = useState(0)
  const [status, setStatus] = useState('Loading preview…')
  const [error, setError] = useState('')
  const canvases = useRef([])
  const pages = Math.ceil(selection.count / layout.perPage)
  const current = Math.min(page, Math.max(0, pages - 1))
  const cards = useMemo(() => proxyPreviewPage(selection, current, layout.perPage), [selection, current, layout.perPage])
  useEffect(() => { setPage(0) }, [selection, layout, artwork])
  useEffect(() => {
    const controller = new AbortController()
    const cache = new Map()
    setStatus('Loading preview…')
    setError('')
    const render = async () => {
      let fallbackUsed = false
      for (const [index, item] of cards.entries()) {
        const { image, fallback } = await proxyArtwork(item.entry, artwork, controller.signal, cache)
        controller.signal.throwIfAborted()
        drawProxy(canvases.current[index], item.entry, layout, image, fallback ? 'minimal' : artwork, {
          tone,
          cutGuides,
          fullLayout,
          showOverlayPill,
          showProxyTag,
        })
        fallbackUsed ||= fallback
      }
      if (!controller.signal.aborted) setStatus(fallbackUsed ? 'Card image unavailable. A minimal proxy will be used.' : 'Preview ready')
    }
    render().catch(() => {
      if (!controller.signal.aborted) { setStatus(''); setError('Could not load the preview image. Please try again.') }
    })
    return () => controller.abort()
  }, [cards, layout, artwork, fullLayout, showOverlayPill, showProxyTag, tone, cutGuides])

  if (!selection.count) return <p className="rounded-lg border border-border p-3 text-xs text-text-muted">No cards match this selection.</p>
  return <section aria-label="All proxy previews" className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-xs font-semibold text-text-secondary">All proxy previews</h3>
      <p className="text-xs text-text-muted">Page {current + 1} of {pages}</p>
    </div>
    <Pagination page={current + 1} pages={pages} onChange={value => setPage(value - 1)} label="Proxy preview" previousLabel="Previous proxy preview page" nextLabel="Next proxy preview page" position="top" />
    <div className={`grid grid-cols-3 rounded-lg border border-border bg-bg-elevated/40 p-2 ${layout.gutter > 0 ? 'gap-2' : 'gap-0.5'}`}>
      {cards.map(({ entry, index }, position) => {
        const labels = proxyLabels(entry)
        const alt = `Proxy preview: ${labels.name}, ${labels.variant}, ${labels.number}, ${labels.language}`
        return <button key={`${index}:${entry.id}`} type="button" disabled={status === 'Loading preview…' || Boolean(error)}
          aria-label={`Enlarge proxy ${index + 1}: ${labels.name}`} className="group relative min-w-0 cursor-zoom-in rounded-sm focus-visible:ring-2 focus-visible:ring-brand-red"
          onClick={() => onEnlarge({ src: canvases.current[position].toDataURL('image/png'), alt: `Proxy ${index + 1}: ${labels.name}` })}>
          <canvas ref={node => { canvases.current[position] = node }} role="img" aria-label={alt}
            className="w-full rounded-sm border border-border bg-white" style={{ aspectRatio: `${layout.width} / ${layout.height}`, visibility: status === 'Loading preview…' || error ? 'hidden' : 'visible' }} />
          <ZoomIn aria-hidden="true" size={13} className="absolute bottom-1 right-1 rounded bg-white/80 text-black opacity-70 group-hover:opacity-100" />
        </button>
      })}
    </div>
    <div className="flex items-center gap-2">
      <button type="button" className="btn-ghost shrink-0 p-2" aria-label="Previous proxy preview page" disabled={current === 0} onClick={() => setPage(current - 1)}><ChevronLeft size={16} /></button>
      <label className="min-w-0 flex-1 text-xs text-text-secondary">Preview page
        <select className="select mt-1 w-full py-1" value={current} onChange={event => setPage(Number(event.target.value))}>
          {Array.from({ length: pages }, (_, index) => <option key={index} value={index}>Page {index + 1} ({index * layout.perPage + 1}–{Math.min(selection.count, (index + 1) * layout.perPage)})</option>)}
        </select>
      </label>
      <button type="button" className="btn-ghost shrink-0 p-2" aria-label="Next proxy preview page" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}><ChevronRight size={16} /></button>
    </div>
    <p role="status" className="text-xs text-text-muted">{status}</p>
    <p className="text-xs text-text-muted">Browse every page and click any proxy to enlarge it.</p>
    {error && <p role="alert" className="text-xs text-brand-red">{error}</p>}
  </section>
}

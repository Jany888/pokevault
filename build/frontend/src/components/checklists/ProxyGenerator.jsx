import PokeBallLoader from '../PokeBallLoader'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Download } from 'lucide-react'
import { logFeatureEvent } from '../../api/client'
import { useQuery } from '@tanstack/react-query'
import Modal from '../ui/Modal'
import Checkbox from '../ui/Checkbox'
import { MAX_PROXY_CARDS, countMissingProxyArtwork, pokedexProxyEntries, proxyEmptyLastPageSlots, proxyLayout, proxySelection } from '../../utils/proxyCards'
import { sortChecklistEntries } from '../../utils/checklistSorting'
import { getPokedex } from '../../api/client'
import { POKEDEX_GENERATIONS } from '../PokedexGenerationFilter'
import ProxyPreviewGallery from './ProxyPreviewGallery'
import ImageZoomOverlay from '../ImageZoomOverlay'
import { useImagePreview } from '../../hooks/useImagePreview'

export default function ProxyGenerator({ name, entries = [], visibleEntries = [], sort, initialScope = 'all', selectedPokedexEntries, pokedexContext: initialPokedexContext, onClose }) {
  // Keep an export consistent if a guest poll refreshes the underlying checklist.
  const [source] = useState(() => ({ entries, visibleEntries, sort, pokedexContext: initialPokedexContext }))
  const pokedexContext = source.pokedexContext
  const [scope, setScope] = useState(initialScope)
  const [artwork, setArtwork] = useState('full')
  const [fullLayout, setFullLayout] = useState('edge')
  const [showOverlayPill, setShowOverlayPill] = useState(true)
  const [showProxyTag, setShowProxyTag] = useState(true)
  const [tone, setTone] = useState('normal')
  const [cutGuides, setCutGuides] = useState('dashed')
  const [spacing, setSpacing] = useState(true)
  const [includeBacks, setIncludeBacks] = useState(false)
  const [paper, setPaper] = useState('a4')
  const [size, setSize] = useState('template')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(null)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const job = useRef(null)
  const [generation, setGeneration] = useState(pokedexContext?.generation || selectedPokedexEntries?.[0]?.generation || 1)
  const { preview, showPreview, closePreview } = useImagePreview()
  const dexQuery = useQuery({
    queryKey: ['pokedex', 'proxies', generation, pokedexContext?.language, pokedexContext?.mode, pokedexContext?.formFamily],
    queryFn: () => getPokedex({ generation, lang: pokedexContext.language, mode: pokedexContext.mode, form_family: pokedexContext.formFamily, status: 'all' }),
    enabled: Boolean(pokedexContext && !selectedPokedexEntries), retry: false, staleTime: 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const selection = useMemo(() => pokedexContext
    ? proxySelection(pokedexProxyEntries(selectedPokedexEntries ? selectedPokedexEntries.filter(entry => entry.generation === generation) : dexQuery.data?.entries || [], pokedexContext.language, generation), [], scope)
    : proxySelection(sortChecklistEntries(source.entries, source.sort), source.visibleEntries, scope),
  [source, scope, pokedexContext, dexQuery.data, generation, selectedPokedexEntries])
  const layout = useMemo(() => proxyLayout(paper, size, { cutGuides, spacing }), [paper, size, cutGuides, spacing])
  useEffect(() => () => job.current?.abort(), [])
  useEffect(() => { setResult(null); setError('') }, [scope, artwork, fullLayout, showOverlayPill, showProxyTag, tone, cutGuides, spacing, includeBacks, layout, generation])

  const close = () => { job.current?.abort(); onClose() }
  const generate = async () => {
    logFeatureEvent('proxy', 'started', selection.count)
    const controller = new AbortController()
    job.current = controller
    setBusy(true)
    setError('')
    setResult(null)
    setProgress({ completed: 0, name: '' })
    try {
      const { downloadProxyPdf } = await import('../../utils/proxyPdf')
      const downloaded = await downloadProxyPdf({
        selection,
        layout,
        artwork,
        fullLayout,
        showOverlayPill,
        showProxyTag,
        tone,
        cutGuides,
        includeBacks,
        name: pokedexContext ? `${name} Gen ${generation}` : name,
        signal: controller.signal,
        onProgress: setProgress,
      })
      if (!controller.signal.aborted) setResult(downloaded)
      logFeatureEvent('proxy', 'completed', selection.count)
    } catch (cause) {
      logFeatureEvent('proxy', controller.signal.aborted ? 'cancelled' : 'failed')
      if (!controller.signal.aborted) setError(cause.message || 'Could not generate proxies. Please try again.')
    } finally {
      if (!controller.signal.aborted) { setBusy(false); setProgress(null) }
    }
  }
  const tooMany = selection.count > MAX_PROXY_CARDS
  const missingArtwork = useMemo(() => countMissingProxyArtwork(selection), [selection])

  return <><Modal isOpen title="Generate proxies" size="xl" onClose={close} isObscured={Boolean(preview)}>
    <div className="space-y-4 p-4 sm:p-5">
      <p className="break-words text-sm font-semibold text-text-primary">{name}</p>
      <div className="grid gap-5 sm:grid-cols-2">
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          {pokedexContext && <label className="block text-xs font-semibold text-text-secondary">Generation
            <select className="select mt-1 w-full" value={generation} onChange={event => setGeneration(Number(event.target.value))}>
              {POKEDEX_GENERATIONS.map(item => <option key={item.id} value={item.id}>Generation {item.id} · {item.region} ({item.range})</option>)}
            </select>
          </label>}
          <label className="block text-xs font-semibold text-text-secondary">Cards to include
            <select className="select mt-1 w-full" value={scope} onChange={event => setScope(event.target.value)}>
              <option value="all">All cards</option>
              <option value="missing">{pokedexContext ? 'Missing Pokémon' : 'Missing cards (including partly owned)'}</option>
              {!pokedexContext && <option value="view">Current filtered view</option>}
              <option value="owned">{pokedexContext ? 'Owned Pokémon' : 'Owned cards (including partly owned)'}</option>
            </select>
          </label>
          {!pokedexContext && <p className="text-xs text-text-muted">Each matching card variant is printed once (multiple copies and duplicates are excluded). The current card sort order is preserved.</p>}
          {pokedexContext && <p className="text-xs text-text-muted">One proxy per Pokémon entry in the selected generation and language. Uses this Pokédex's completion mode and ownership marks. All cards includes owned and missing entries.</p>}
          <label className="block text-xs font-semibold text-text-secondary">Image style
            <select className="select mt-1 w-full" value={artwork} onChange={event => setArtwork(event.target.value)}>
              <option value="full">{pokedexContext ? 'Preferred card image' : 'Full card image'}</option>
              <option value="minimal">{pokedexContext ? 'Pokémon artwork (placeholder)' : 'Minimal placeholder (your template)'}</option>
            </select>
          </label>
          {artwork === 'full' && (
            <label className="block text-xs font-semibold text-text-secondary">Full-art layout
              <select className="select mt-1 w-full" value={fullLayout} onChange={event => setFullLayout(event.target.value)}>
                <option value="edge">Edge-to-edge (clean)</option>
                <option value="footer">Classic (white footer margin)</option>
              </select>
            </label>
          )}
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {artwork === 'full' && fullLayout === 'edge' && (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                <Checkbox checked={showOverlayPill} onChange={event => setShowOverlayPill(event.target.checked)} />
                <span>Show overlay badge</span>
              </label>
            )}
            <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
              <Checkbox checked={showProxyTag} onChange={event => setShowProxyTag(event.target.checked)} />
              <span>Show PROXY label</span>
            </label>
          </div>
          <p className="text-xs text-text-muted">{pokedexContext ? 'Choose Pokémon artwork or your preferred card. Entries without an available preferred card use Pokémon artwork. No card is chosen automatically.' : artwork === 'full' ? 'Uses the large card image, including your uploaded corrections. Unavailable images use the minimal template and are reported after download.' : 'Uses your Poké Ball placeholder with the card name, set, number, variant, and language.'}</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs font-semibold text-text-secondary">Appearance / Ink saver
              <select className="select mt-1 w-full" value={tone} onChange={event => setTone(event.target.value)}>
                <option value="normal">Full color</option>
                <option value="faded">Faded (60%)</option>
                <option value="grayscale">Grayscale (ink saver)</option>
                <option value="grayscale_faded">Grayscale & faded</option>
              </select>
            </label>
            <label className="block text-xs font-semibold text-text-secondary">Cut guides
              <select className="select mt-1 w-full" value={cutGuides} onChange={event => setCutGuides(event.target.value)}>
                <option value="dashed">Dashed border</option>
                <option value="crop">Corner crop marks</option>
              </select>
            </label>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
              <Checkbox checked={spacing} onChange={event => setSpacing(event.target.checked)} />
              <span>Add spacing between cards</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
              <Checkbox checked={includeBacks} onChange={event => setIncludeBacks(event.target.checked)} />
              <span>Include double-sided card backs (mirrored back pages)</span>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs font-semibold text-text-secondary">Paper
              <select className="select mt-1 w-full" value={paper} onChange={event => setPaper(event.target.value)}>
                <option value="a4">A4</option><option value="letter">US Letter</option>
              </select>
            </label>
            <label className="block text-xs font-semibold text-text-secondary">Card size
              <select className="select mt-1 w-full" value={size} onChange={event => setSize(event.target.value)}>
                <option value="template">65 × 90 mm</option><option value="standard">63 × 88 mm</option>
              </select>
            </label>
          </div>
        </fieldset>
        {pokedexContext && !selectedPokedexEntries && dexQuery.isFetching ? <p role="status" className="text-xs text-text-muted">Loading generation…</p>
          : pokedexContext && !selectedPokedexEntries && dexQuery.isError ? <p role="alert" className="text-sm text-brand-red">Could not load this generation.</p>
          : !tooMany && <ProxyPreviewGallery selection={selection} layout={layout} artwork={artwork} fullLayout={fullLayout} showOverlayPill={showOverlayPill} showProxyTag={showProxyTag} tone={tone} cutGuides={cutGuides} onEnlarge={showPreview} />}
      </div>
      <div className="space-y-2 rounded-lg border border-border bg-bg-elevated/40 p-3 text-xs text-text-secondary">
        {(() => {
          const frontPages = Math.ceil(selection.count / layout.perPage)
          const totalPages = includeBacks ? frontPages * 2 : frontPages
          const emptySlots = proxyEmptyLastPageSlots(selection.count, layout.perPage)
          return (
            <p role="status" className="font-semibold text-text-primary">
              {selection.count} {selection.count === 1 ? 'proxy' : 'proxies'} · {totalPages} {totalPages === 1 ? 'page' : 'pages'}
              {includeBacks && frontPages > 0 ? ` (${frontPages} front + ${frontPages} back)` : ''} · {layout.perPage} per page
              {emptySlots > 0 && (
                <span className="font-normal text-text-secondary">
                  {' '}· {emptySlots} empty {emptySlots === 1 ? 'slot' : 'slots'} on last page
                </span>
              )}
            </p>
          )
        })()}
        {artwork === 'full' && missingArtwork.entries > 0 && (
          <p role="status" className="flex items-start gap-1.5 text-yellow">
            <AlertTriangle size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>
              {missingArtwork.entries} {missingArtwork.entries === 1 ? 'card has' : 'cards have'} no artwork scan and will print using the minimal text template.
            </span>
          </p>
        )}
        <p>Print the PDF at 100% / actual size, with page scaling disabled. {cutGuides === 'crop' ? 'Cut along the corner crop marks.' : 'Cut along the dashed borders.'}{includeBacks ? ' Flip on the long edge for double-sided printing.' : ''} Proxies do not change ownership or collection progress.</p>
      </div>
      {tooMany && <p role="alert" className="text-xs text-brand-red">A PDF can contain up to {MAX_PROXY_CARDS} proxies. Use the current filtered view to reduce the selection.</p>}
      {busy && <div className="space-y-1">
        <progress aria-label="Proxy generation progress" className="w-full accent-brand-red" max={selection.count} value={progress?.completed || 0} />
        <p role="status" className="break-words text-xs text-text-secondary">Preparing {progress?.completed || 0}/{selection.count}{progress?.name ? ` · ${progress.name}` : ''}</p>
      </div>}
      {error && <p role="alert" className="text-sm text-brand-red">{error}</p>}
      {result && <div role="status" className="space-y-1 text-sm text-green">
        <p>Downloaded {result.count} {result.count === 1 ? 'proxy' : 'proxies'}.</p>
        {result.fallbacks > 0 && <p className="text-yellow">{result.fallbacks} {result.fallbacks === 1 ? 'proxy used' : 'proxies used'} the minimal template because the card image was unavailable.</p>}
      </div>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={close}>{busy ? 'Cancel' : 'Close'}</button>
        <button type="button" className="btn-primary" disabled={busy || !selection.count || tooMany || Boolean(pokedexContext && !selectedPokedexEntries && (dexQuery.isFetching || dexQuery.isError))} onClick={generate}>
          {busy ? <PokeBallLoader size={20} /> : <Download size={16} />} {busy ? 'Generating…' : 'Download PDF'}
        </button>
      </div>
    </div>
  </Modal>{preview && <ImageZoomOverlay src={preview.src} alt={preview.alt} onClose={closePreview} />}</>
}

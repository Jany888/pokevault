import PokeBallLoader from '../PokeBallLoader'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, } from 'lucide-react'
import { logFeatureEvent } from '../../api/client'
import { useQuery } from '@tanstack/react-query'
import Modal from '../ui/Modal'
import { MAX_PROXY_CARDS, pokedexProxyEntries, proxyLayout, proxySelection } from '../../utils/proxyCards'
import { sortChecklistEntries } from '../../utils/checklistSorting'
import { getPokedex } from '../../api/client'
import { POKEDEX_GENERATIONS } from '../PokedexGenerationFilter'
import ProxyPreviewGallery from './ProxyPreviewGallery'
import ImageZoomOverlay from '../ImageZoomOverlay'
import { useImagePreview } from '../../hooks/useImagePreview'

export default function ProxyGenerator({ name, entries = [], visibleEntries = [], sort, initialScope = 'missing', selectedPokedexEntries, pokedexContext: initialPokedexContext, onClose }) {
  // Keep an export consistent if a guest poll refreshes the underlying checklist.
  const [source] = useState(() => ({ entries, visibleEntries, sort, pokedexContext: initialPokedexContext }))
  const pokedexContext = source.pokedexContext
  const [scope, setScope] = useState(initialScope)
  const [quantities, setQuantities] = useState('copies')
  const [artwork, setArtwork] = useState('minimal')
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
    ? proxySelection(pokedexProxyEntries(selectedPokedexEntries ? selectedPokedexEntries.filter(entry => entry.generation === generation) : dexQuery.data?.entries || [], pokedexContext.language, generation), [], scope, 'one')
    : proxySelection(sortChecklistEntries(source.entries, source.sort), source.visibleEntries, scope, quantities),
  [source, scope, quantities, pokedexContext, dexQuery.data, generation, selectedPokedexEntries])
  const layout = useMemo(() => proxyLayout(paper, size), [paper, size])
  useEffect(() => () => job.current?.abort(), [])
  useEffect(() => { setResult(null); setError('') }, [scope, quantities, artwork, layout, generation])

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
      const downloaded = await downloadProxyPdf({ selection, layout, artwork, name: pokedexContext ? `${name} Gen ${generation}` : name, signal: controller.signal, onProgress: setProgress })
      if (!controller.signal.aborted) setResult(downloaded)
      logFeatureEvent('proxy', 'completed', selection.count)
    } catch (cause) {
      logFeatureEvent('proxy', controller.signal.aborted ? 'cancelled' : 'failed')
      if (!controller.signal.aborted) setError(cause.message || 'Could not generate proxies. Please try again.')
    } finally {
      if (!controller.signal.aborted) { setBusy(false); setProgress(null) }
    }
  }
  const copyLabel = scope === 'missing' ? 'Missing copies' : scope === 'owned' ? 'Owned copies' : 'Required copies'
  const tooMany = selection.count > MAX_PROXY_CARDS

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
              <option value="missing">{pokedexContext ? 'Missing Pokémon' : 'Missing cards (including partly owned)'}</option>
              <option value="all">All cards</option>
              {!pokedexContext && <option value="view">Current filtered view</option>}
              <option value="owned">{pokedexContext ? 'Owned Pokémon' : 'Owned cards (including partly owned)'}</option>
            </select>
          </label>
          {!pokedexContext && <><label className="block text-xs font-semibold text-text-secondary">Quantity
            <select className="select mt-1 w-full" value={quantities} onChange={event => setQuantities(event.target.value)}>
              <option value="copies">{copyLabel}</option><option value="one">One per card variant</option>
            </select>
          </label>
          <p className="text-xs text-text-muted">{quantities === 'one' ? 'Each selected variant is printed once.' : scope === 'missing' ? 'Prints only the copies still missing. For example, 1 owned out of 3 prints 2 proxies.' : scope === 'owned' ? 'Prints the owned quantity of each selected variant.' : 'Prints the required quantity of each selected variant.'} The current card sort order is preserved.</p></>}
          {pokedexContext && <p className="text-xs text-text-muted">One proxy per Pokémon entry in the selected generation and language. Uses this Pokédex's completion mode and ownership marks. All cards includes owned and missing entries.</p>}
          <label className="block text-xs font-semibold text-text-secondary">Image style
            <select className="select mt-1 w-full" value={artwork} onChange={event => setArtwork(event.target.value)}>
              <option value="minimal">{pokedexContext ? 'Pokémon artwork (placeholder)' : 'Minimal placeholder (your template)'}</option>
              <option value="full">{pokedexContext ? 'Preferred card image' : 'Full card image'}</option>
            </select>
          </label>
          <p className="text-xs text-text-muted">{pokedexContext ? 'Choose Pokémon artwork or your preferred card. Entries without an available preferred card use Pokémon artwork. No card is chosen automatically.' : artwork === 'full' ? 'Uses the large card image, including your uploaded corrections. Unavailable images use the minimal template and are reported after download.' : 'Uses your Poké Ball placeholder with the card name, set, number, variant, and language.'}</p>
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
          : !tooMany && <ProxyPreviewGallery selection={selection} layout={layout} artwork={artwork} onEnlarge={showPreview} />}
      </div>
      <div className="space-y-2 rounded-lg border border-border bg-bg-elevated/40 p-3 text-xs text-text-secondary">
        <p role="status" className="font-semibold text-text-primary">{selection.count} {selection.count === 1 ? 'proxy' : 'proxies'} · {Math.ceil(selection.count / layout.perPage)} {Math.ceil(selection.count / layout.perPage) === 1 ? 'page' : 'pages'} · {layout.perPage} per page</p>
        <p>Print the PDF at 100% / actual size, with page scaling disabled. Cut along the dashed borders. Proxies do not change ownership or collection progress.</p>
      </div>
      {tooMany && <p role="alert" className="text-xs text-brand-red">A PDF can contain up to {MAX_PROXY_CARDS} proxies. Use the current view or one per variant to reduce the selection.</p>}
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

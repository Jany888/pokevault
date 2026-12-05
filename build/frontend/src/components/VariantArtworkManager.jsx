import { useDeferredValue, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, ExternalLink, Plus, Regex, RotateCcw, Search, X } from 'lucide-react'
import toast from 'react-hot-toast'
import { addVariantArtworkReview, getApiErrorMessage, getVariantArtworkOptions, getVariantArtworkReviews, queueVariantArtwork, updateVariantArtworkReview } from '../api/client'
import { invalidateChecklistState } from '../utils/queryInvalidation'
import { resolveChecklistImageUrl } from '../utils/imageUrl'
import { useSettings } from '../contexts/SettingsContext'
import CataloguePicker from './checklists/CataloguePicker'
import ImageOverrideEditor from './checklists/ImageOverrideEditor'
import Checkbox from './ui/Checkbox'
import Modal from './ui/Modal'
import PriceValue from './PriceValue'
import ImageZoomOverlay from './ImageZoomOverlay'
import { useImagePreview } from '../hooks/useImagePreview'
import Pagination from './ui/Pagination'
import ArtworkHistory from './ArtworkHistory'
import { TCGDEX_LANGUAGES } from '../utils/tcgdexLanguages'
import ReplaceImageButton from './card-system/ReplaceImageButton'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import LoadingIndicator from './ui/LoadingIndicator'

export default function VariantArtworkManager() {
  const queryClient = useQueryClient()
  const confirm = useConfirmDialog()
  const { currency, settings } = useSettings()
  const [setId, setSetId] = useState('')
  const [sourceUrl, setSourceUrl] = useState('')
  const [includeStandard, setIncludeStandard] = useState(false)
  const [replace, setReplace] = useState(false)
  const [status, setStatus] = useState('review')
  const [reviewSet, setReviewSet] = useState('')
  const [reviewLanguage, setReviewLanguage] = useState('all')
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [regexMode, setRegexMode] = useState(false)
  const deferredSearch = useDeferredValue(regexMode ? search : search.trim())
  const [selecting, setSelecting] = useState(false)
  const [selectedCard, setSelectedCard] = useState(null)
  const [variantKey, setVariantKey] = useState('')
  const [editing, setEditing] = useState(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const { preview, showPreview, closePreview } = useImagePreview()
  const { data: options } = useQuery({ queryKey: ['variant-artwork', 'options'], queryFn: getVariantArtworkOptions, staleTime: 60000 })
  const sets = Array.isArray(options?.sets) ? options.sets : []
  const reviewLanguages = options?.languages || [...new Set(sets.map(set => set.lang))]
  const { data, isError, isLoading, error } = useQuery({ queryKey: ['variant-artwork', 'reviews', status, reviewSet, reviewLanguage, deferredSearch, regexMode, page, currency, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: () => getVariantArtworkReviews({ status, set_id: reviewSet || undefined, lang: reviewLanguage, q: deferredSearch || undefined, regex: regexMode || undefined, page }),
    retry: false, refetchInterval: query => query.state.error?.response?.status === 422 ? false : 15000 })
  const invalidPattern = regexMode && isError && error?.response?.status === 422
  const refresh = async () => {
    await Promise.all([invalidateChecklistState(queryClient), queryClient.invalidateQueries({ queryKey: ['sync-status'] })])
  }
  const queue = useMutation({ mutationFn: () => queueVariantArtwork({ set_id: setId || null,
    set_url: setId && sourceUrl ? sourceUrl : null, include_standard: includeStandard, refresh: replace }),
  onSuccess: async () => { toast.success('Variant image job queued. Progress appears in Download progress & controls.'); await refresh() },
  onError: error => toast.error(getApiErrorMessage(error)) })
  const add = useMutation({ mutationFn: () => addVariantArtworkReview({ card_id: selectedCard.id, variant_key: variantKey }),
    onSuccess: async result => { setSelectedCard(null); setStatus(result.status === 'manual' ? 'manual' : 'review'); setReviewSet(''); setSearch(''); setPage(1); await refresh(); toast.success('Card variant added to image review') },
    onError: error => toast.error(getApiErrorMessage(error)) })
  const action = useMutation({ mutationFn: ({ id, action }) => updateVariantArtworkReview(id, action), onSuccess: refresh,
    onError: error => toast.error(getApiErrorMessage(error)) })
  const items = Array.isArray(data?.items) ? data.items : []
  const pages = Math.max(1, Math.ceil((data?.total || 0) / 20))
  useEffect(() => { if (data && page > pages) setPage(pages) }, [data, page, pages])
  const pagination = position => <Pagination page={page} pages={pages} onChange={setPage} disabled={isLoading} label="Image review" previousLabel="Previous image review page" nextLabel="Next image review page" position={position} />
  const chooseSet = id => {
    setSetId(id)
    const selected = sets.find(item => item.id === id)
    setSourceUrl(selected?.set_url || '')
  }
  return <section className="space-y-4 rounded-2xl border border-border bg-bg-card p-4 sm:p-5" aria-label="Variant artwork controls">
    <div><h2 className="text-base font-bold">Reverse holo images & review</h2>
      <p className="mt-1 text-xs text-text-secondary">Download exact PriceCharting variant images for cards with confirmed standard and reverse holo printings. Secret/full-art cards above the main-set count are excluded. Uncertain matches are queued below without downloading a candidate image. Your uploads always take priority.</p>
      <p className="mt-2 text-xs text-text-muted">Choose All collections to process every enabled collection, or select one set. Each collection keeps its own source URL and automatic cutoff. The main Sync button also refreshes reverse holo images after updating the catalogue.</p>
    </div>
    <div>
      <label className="block text-xs text-text-secondary">Image collection scope
        <select className="select mt-1 w-full" value={setId} onChange={event => chooseSet(event.target.value)}>
          <option value="">All collections</option>
          {sets.map(set => <option key={set.id} value={set.id}>{set.name} · {set.lang.toUpperCase()}</option>)}
        </select>
      </label>
    </div>
    <p className="text-xs text-text-muted">The reverse holo cutoff is determined automatically from the set's printed size or confirmed normal/reverse variants. Cards beyond that range and full-art/secret cards are skipped before image matching. Matching currently verifies English images; other languages require review.</p>
    {setId && <label className="block text-xs text-text-secondary">PriceCharting set URL
      <input type="url" className="input mt-1 w-full" value={sourceUrl} onChange={event => setSourceUrl(event.target.value)} placeholder="https://www.pricecharting.com/console/pokemon-..." />
    </label>}
    <div className="space-y-3 text-xs text-text-secondary">
      <label className="flex cursor-pointer items-start gap-2"><Checkbox checked={includeStandard} onChange={event => setIncludeStandard(event.target.checked)} />Also try confirmed normal, non-holo, and holo companion images</label>
      <label className="flex cursor-pointer items-start gap-2"><Checkbox checked={replace} onChange={event => setReplace(event.target.checked)} />Refresh the source index and previously downloaded images (preserves uploads and dismissed entries)</label>
    </div>
    <button type="button" className="btn-primary" disabled={!setId && !sets.length || queue.isPending} onClick={() => queue.mutate()}><Download size={16} /> Download variant images</button>
    <p className="text-xs text-text-muted">Uses cached, verified set indexes where available. If PriceCharting blocks a request or no exact match is found, use the review list to upload your own image. This job shares the sync queue and never changes ownership or variants.</p>
    <div className="space-y-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">Image review</h3><div className="flex flex-wrap gap-2"><button type="button" className="btn-ghost" onClick={() => setHistoryOpen(true)}>Image history</button><button type="button" className="btn-ghost" onClick={() => setSelecting(true)}><Plus size={15} /> Add card to review</button></div></div>
      <p className="text-xs text-text-muted">Dismiss confirms that the current image is correct. Uploading a correction anywhere in the app resolves its review entry automatically. Open Image history to undo mistakes.</p>
      <div><div className="mb-1 flex flex-wrap items-center justify-between gap-2"><label htmlFor="image-review-search" className="block text-xs text-text-secondary">Search image review</label>
          <button type="button" aria-label="Regex mode for image review" aria-pressed={regexMode} title="Search image review using a regular expression"
            className={`btn-ghost min-h-9 gap-1.5 px-2 text-xs ${regexMode ? 'border-brand-red/50 bg-brand-red/10 text-brand-red' : ''}`}
            onClick={() => { setRegexMode(value => !value); setPage(1) }}><Regex size={15} aria-hidden="true" /> Regex</button>
        </div>
        <div className="relative"><Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-3 text-text-muted" />
          <input id="image-review-search" type="search" className="search-with-clear input w-full pl-9 pr-9" value={search} maxLength={255} placeholder={regexMode ? 'bulbasaur|ninetales' : 'Card name, set, number, language, or variant…'}
            aria-invalid={Boolean(invalidPattern)} aria-describedby={invalidPattern ? 'image-review-search-error' : regexMode ? 'image-review-regex-help' : undefined}
            onChange={event => { setSearch(event.target.value); setPage(1) }} />
          {search && <button type="button" className="absolute right-2 top-2 grid size-7 place-items-center rounded text-text-muted hover:text-brand-red" aria-label="Clear image review search" onClick={() => { setSearch(''); setPage(1) }}><X size={14} /></button>}
        </div>
        {regexMode && <p id="image-review-regex-help" className="mt-2 text-xs text-text-muted">Case-insensitive by default. Matches each card name, set, number, language, or variant. Enter a pattern without /slashes/, such as <code>bulbasaur|ninetales</code> or <code>^Reverse Holo$</code>.</p>}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <label className="min-w-0 flex-1 text-xs text-text-secondary">Image review language
          <select className="select mt-1 w-full" value={reviewLanguage} onChange={event => { setReviewLanguage(event.target.value); setReviewSet(''); setPage(1) }}>
            <option value="all">All downloaded languages</option>{reviewLanguages.map(code => <option key={code} value={code}>{TCGDEX_LANGUAGES.find(language => language.code === code)?.name || code.toUpperCase()}</option>)}
          </select>
        </label>
        <label className="min-w-0 flex-1 text-xs text-text-secondary">Image review status
          <select className="select mt-1 w-full" value={status} onChange={event => { setStatus(event.target.value); setPage(1) }}>
            <option value="review">Needs review ({data?.counts?.review || 0})</option><option value="downloaded">Downloaded ({data?.counts?.downloaded || 0})</option>
            <option value="manual">Uploaded ({data?.counts?.manual || 0})</option><option value="dismissed">Dismissed ({data?.counts?.dismissed || 0})</option><option value="all">All statuses</option>
          </select>
        </label>
        <label className="min-w-0 flex-1 text-xs text-text-secondary">Image review collection
          <select className="select mt-1 w-full" value={reviewSet} onChange={event => { setReviewSet(event.target.value); setPage(1) }}>
            <option value="">All collections</option>{sets.filter(set => reviewLanguage === 'all' || set.lang === reviewLanguage).map(set => <option key={set.id} value={set.id}>{set.name} · {set.lang.toUpperCase()}</option>)}
          </select>
        </label>
      </div>
      {isError && <p id="image-review-search-error" role="alert" className="text-xs text-brand-red">{getApiErrorMessage(error, 'Could not load image review.')}</p>}
      {isLoading && <LoadingIndicator compact label="Searching image review" />}
      {!items.length && !isError && !isLoading && <p className="text-xs text-text-muted">{deferredSearch ? 'No card variants match your search and filters.' : 'No card variants in this review view.'}</p>}
      {pagination('top')}
      <div className="space-y-3">{items.map(item => <article key={item.variant_id} className="flex min-w-0 gap-3 rounded-xl border border-border p-3">
        <button type="button" className="h-24 w-16 shrink-0 rounded focus-visible:ring-2 focus-visible:ring-brand-red" aria-label={`Enlarge ${item.card.name} ${item.variant} image`}
          onClick={() => showPreview({ src: resolveChecklistImageUrl(item, 'large'), alt: `${item.card.name} ${item.variant}`, quote: item.price_quote })}>
          <img src={resolveChecklistImageUrl(item)} alt={`${item.card.name} ${item.variant}`} loading="lazy" className="h-full w-full rounded object-contain" />
        </button>
        <div className="min-w-0 flex-1 space-y-2">
          <p className="break-words text-sm font-bold">{item.card.name} · #{item.card.number} · {item.card.lang.toUpperCase()}</p>
          <p className="break-words text-xs text-text-muted">{item.card.set_ref?.name || item.card.set_id}</p>
          <p className="break-words text-xs font-semibold">{item.variant}</p><PriceValue quote={item.price_quote} className="card-price-highlight" />
          <p className="break-words text-xs text-text-secondary">{item.reason || 'Verified variant image downloaded'}</p>
          <div className="flex flex-wrap gap-2">
            <ReplaceImageButton label={`Replace ${item.card.name} ${item.variant} image`} onClick={() => setEditing({ card: item.card, variantKey: item.variant_key, variantName: item.variant, imageUrl: item.image_url, hasOverride: item.has_image_override })} />
            {item.source_url && <a className="btn-ghost px-2 py-2 text-xs" href={item.source_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} /> Source</a>}
            {item.status === 'review' && <button type="button" className="btn-ghost px-2 py-2 text-xs" disabled={action.isPending} onClick={() => action.mutate({ id: item.variant_id, action: 'dismiss' })}>Dismiss</button>}
            {item.status === 'dismissed' && <button type="button" className="btn-ghost px-2 py-2 text-xs" disabled={action.isPending} onClick={() => action.mutate({ id: item.variant_id, action: 'reopen' })}>Reopen review</button>}
            {item.has_downloaded_image && <button type="button" className="btn-ghost px-2 py-2 text-xs" disabled={action.isPending} onClick={async () => {
              if (await confirm({ title: 'Remove downloaded image?', message: `${item.card.name} · ${item.variant} will return to its default image.`, confirmLabel: 'Remove image', destructive: true })) action.mutate({ id: item.variant_id, action: 'reset' })
            }}><RotateCcw size={14} /> Remove downloaded image</button>}
          </div>
        </div>
      </article>)}</div>
      {pagination('bottom')}
    </div>
    {selecting && <CataloguePicker selectionOnly onClose={() => setSelecting(false)} onSelect={card => {
      setSelecting(false); setSelectedCard(card); setVariantKey(card.variants.find(variant => /reverse|expansion stamp/i.test(variant.name))?.key || card.variants[0]?.key || '')
    }} />}
    {selectedCard && <Modal isOpen title="Add card to image review" onClose={() => setSelectedCard(null)} size="sm"><div className="space-y-4 p-4">
      <p className="break-words text-sm font-bold">{selectedCard.name} · #{selectedCard.number}</p>
      <label className="block text-xs text-text-secondary">Card image variant<select className="select mt-1 w-full" value={variantKey} onChange={event => setVariantKey(event.target.value)}>
        {selectedCard.variants.map(variant => <option key={variant.key} value={variant.key}>{variant.name}</option>)}
      </select></label>
      <button type="button" className="btn-primary w-full" disabled={!variantKey || add.isPending} onClick={() => add.mutate()}>Add to review</button>
    </div></Modal>}
    {editing && <ImageOverrideEditor {...editing} onClose={() => setEditing(null)} />}
    {historyOpen && <ArtworkHistory onClose={() => setHistoryOpen(false)} />}
    {preview && <ImageZoomOverlay src={preview.src} alt={preview.alt} onClose={closePreview} caption={<PriceValue quote={preview.quote} />} />}
  </section>
}

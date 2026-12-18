import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Bookmark, Copy, Download, Eye, EyeOff, Merge, Pencil, Plus, Share2, ShoppingCart, Star, Store, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { adoptSavedView, getApiErrorMessage, getChecklistLists, getOfficialCollectionLanguages, getSavedViewRarities, getSharedSavedView, getSavedViewCartItems, getShops, resolveSavedView, summarizeSavedView, savedViewCartSnapshot, shareSavedView } from '../api/client'
import { useSavedViews } from '../hooks/useSavedViews'
import { useCatalogueDetailNavigation } from '../hooks/useCatalogueDetailNavigation'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useSettings } from '../contexts/SettingsContext'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import { checklistOwnership } from '../utils/checklistFilters'
import { defaultSavedSource, hasMultipleIncludeFilters, lowestShopOfferPrice, normalizeSavedDefinition, SAVED_VIEW_SORT_OPTIONS } from '../utils/savedViews'
import { resolveChecklistImageUrl } from '../utils/imageUrl'
import ChecklistNav from '../components/checklists/ChecklistNav'
import ChecklistQrCode from '../components/checklists/ChecklistQrCode'
import PublicCardDetails from '../components/checklists/PublicCardDetails'
import CardSummary from '../components/card-system/CardSummary'
import CartAddButton from '../components/cart/CartAddButton'
import PriceValue from '../components/PriceValue'
import ImageZoomOverlay from '../components/ImageZoomOverlay'
import LoadingIndicator from '../components/ui/LoadingIndicator'
import LoadingImage from '../components/ui/LoadingImage'
import Modal from '../components/ui/Modal'
import Pagination from '../components/ui/Pagination'
import SavedViewMetadata from '../components/checklists/SavedViewMetadata'
import SavedViewFilterEditor from '../components/saved-views/SavedViewFilterEditor'
import ShopIcon from '../components/shops/ShopIcon'
import { useShoppingCart } from '../contexts/ShoppingCartContext'

const initialDefinition = () => ({ operation: 'source', sort: 'release_desc', source: defaultSavedSource() })
const errorMessage = error => error.response ? getApiErrorMessage(error) : error.message

function formatShopMoney(amount, currency = 'EUR') {
  const symbol = currency === 'USD' ? '$' : currency === 'GBP' ? '£' : '€'
  return `${symbol}${Number(amount).toFixed(2)}`
}

function ViewCardPrices({ quote, shopAvailability }) {
  const shopPrice = lowestShopOfferPrice(shopAvailability)
  if (!shopPrice) {
    return <PriceValue quote={quote} className="card-price-highlight" />
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1">
        <span className="text-[10px] font-semibold text-text-muted">Market</span>
        <PriceValue quote={quote} className="card-price-highlight" />
      </div>
      <span
        title={`Lowest matching shop offer (${shopPrice.count} offer${shopPrice.count === 1 ? '' : 's'})`}
        className="inline-flex items-center gap-1 rounded border border-green/35 bg-green/10 px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-green"
      >
        <Store size={10} aria-hidden="true" />
        <span>{shopPrice.multiple ? 'Shop from ' : 'Shop '}{formatShopMoney(shopPrice.amount, shopPrice.currency)}</span>
      </span>
    </div>
  )
}

function ViewVisibility({ view, store }) {
  const visible = view.is_public !== false
  const change = useMutation({ mutationFn: () => store.save({ ...view, is_public: !visible }), onError: error => toast.error(errorMessage(error)) })
  if (!store.admin) return null
  return <button type="button" className={`btn-ghost min-h-11 min-w-11 shrink-0 p-2 ${visible ? 'text-green' : 'text-red-500'}`} aria-pressed={visible} aria-label={`${visible ? 'Hide' : 'Publish'} view ${view.name}`} title={visible ? 'Visible: hide this view and its live links' : 'Hidden: publish this view and its live links'} disabled={change.isPending} onClick={() => change.mutate()}>{visible ? <Eye size={18} className="text-green" /> : <EyeOff size={18} className="text-red-500" />}</button>
}

function ViewFavorite({ view, store }) {
  const isFavorite = Boolean(view.is_favorite)
  const change = useMutation({
    mutationFn: () => store.save({ ...view, is_favorite: !isFavorite }),
    onError: error => toast.error(errorMessage(error)),
  })
  if (view.read_only) return null
  return (
    <button
      type="button"
      className={`btn-ghost min-h-11 min-w-11 shrink-0 p-2 ${isFavorite ? 'text-yellow' : 'text-text-muted hover:text-yellow'}`}
      aria-pressed={isFavorite}
      aria-label={isFavorite ? `Remove ${view.name} from favourites` : `Pin ${view.name} as favourite`}
      title={isFavorite ? 'Remove from favourites' : 'Pin favourite view to top'}
      disabled={change.isPending}
      onClick={() => change.mutate()}
    >
      <Star size={17} className={isFavorite ? 'fill-current' : ''} aria-hidden="true" />
    </button>
  )
}

function ViewEditor({ view, store, onClose, onSaved }) {
  const [name, setName] = useState(view?.name || '')
  const [definition, setDefinition] = useState(() => structuredClone(view?.definition || initialDefinition()))
  const { data: lists = [] } = useQuery({ queryKey: ['saved-view-lists', store.admin], queryFn: () => getChecklistLists() })
  const { data: languages = [] } = useQuery({ queryKey: ['checklists', 'collection-languages'], queryFn: getOfficialCollectionLanguages })
  const { data: shopsPayload } = useQuery({ queryKey: ['saved-view-shops', store.admin], queryFn: () => getShops({ active_only: true }) })
  const { data: rarities = [] } = useQuery({ queryKey: ['saved-view-rarities'], queryFn: getSavedViewRarities })
  const shops = shopsPayload?.shops || []
  const save = useMutation({ mutationFn: () => store.save({ ...view, name: name.trim(), definition }), onSuccess: onSaved, onError: error => toast.error(errorMessage(error)) })

  const normalizedState = useMemo(() => {
    try {
      return { normalized: normalizeSavedDefinition(definition), error: null }
    } catch (err) {
      return { normalized: null, error: err.message || 'Check your filter settings.' }
    }
  }, [definition])
  const err = normalizedState.error
  const valid = !err

  const debouncedPreview = useDebouncedValue(normalizedState.normalized, 350)
  const previewSignature = debouncedPreview ? JSON.stringify(debouncedPreview) : null
  const preview = useQuery({
    queryKey: ['saved-view-editor-preview', previewSignature, store.admin],
    queryFn: ({ signal }) => summarizeSavedView(debouncedPreview, signal),
    enabled: Boolean(debouncedPreview),
    retry: false,
    staleTime: 15000,
  })

  return <Modal isOpen title={view?.id ? 'Edit saved view' : 'New live view'} onClose={save.isPending ? undefined : onClose} size="lg"><form className="min-w-0 space-y-4 p-4 sm:p-5" onSubmit={event => { event.preventDefault(); if (valid) save.mutate() }}>
    <label className="block text-xs text-text-secondary">View name<input autoFocus className="input mt-1 w-full" maxLength={80} value={name} required onChange={event => setName(event.target.value)} /></label>
    <SavedViewFilterEditor definition={definition} onChange={setDefinition} lists={lists} languages={languages} shops={shops} rarities={rarities} />
    <label className="block text-xs text-text-secondary">View order<select className="select mt-1 w-full" value={definition.sort} onChange={event => setDefinition({ ...definition, sort: event.target.value })}>{SAVED_VIEW_SORT_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    {err ? (
      <p role="alert" className="text-xs text-brand-red">{err}</p>
    ) : (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-bg-elevated/50 px-3 py-2 text-xs">
        <span className="text-text-secondary">Live match preview</span>
        {preview.isFetching ? (
          <LoadingIndicator compact label="Counting matching cards" />
        ) : preview.isError ? (
          <span className="text-text-muted">Preview unavailable</span>
        ) : preview.data ? (
          <span className="flex flex-wrap items-center gap-2 font-semibold text-text-primary tabular-nums">
            <span>{preview.data.card_count.toLocaleString('en')} card{preview.data.card_count === 1 ? '' : 's'} match</span>
            {preview.data.shop_summary && (
              <span className="text-green">
                · {preview.data.shop_summary.by_shop?.length || 0} shop{preview.data.shop_summary.by_shop?.length === 1 ? '' : 's'}
              </span>
            )}
          </span>
        ) : null}
      </div>
    )}
    <p className="text-xs text-text-muted">{store.admin ? 'Saved to your account.' : 'Kept for this browser session.'} Views stay live as prices, ownership and catalogue data change.</p>
    <button type="submit" className="btn-primary w-full" disabled={!name.trim() || !valid || save.isPending}>{save.isPending ? <LoadingIndicator compact label="Saving view" /> : 'Save view'}</button>
  </form></Modal>
}

function MergeView({ current, store, onClose, onSaved }) {
  const [targetId, setTarget] = useState('')
  const [operation, setOperation] = useState('')
  const [destination, setDestination] = useState('new')
  const [name, setName] = useState(`${current.name} merged`.slice(0, 80))
  const target = store.views.find(view => view.id === targetId)
  const save = useMutation({ mutationFn: () => store.save({ ...(destination === 'update' ? target : {}), name: destination === 'update' ? target.name : name.trim(),
    definition: { operation, operands: [target.definition, current.definition], sort: target.definition.sort } }), onSuccess: onSaved, onError: error => toast.error(errorMessage(error)) })
  return <Modal isOpen title="Merge live views" size="md" onClose={save.isPending ? undefined : onClose}><form className="space-y-4 p-4 sm:p-5" onSubmit={event => { event.preventDefault(); if (target && operation) save.mutate() }}>
    <label className="block text-xs text-text-secondary">Merge with<select className="select mt-1 w-full" value={targetId} required onChange={event => setTarget(event.target.value)}><option value="">Choose one of your views</option>{store.views.filter(view => view.id !== current.id).map(view => <option key={view.id} value={view.id}>{view.name}</option>)}</select></label>
    <label className="block text-xs text-text-secondary">Merge method<select className="select mt-1 w-full" value={operation} required onChange={event => setOperation(event.target.value)}><option value="">Choose how to combine cards</option><option value="any">Combine cards from either view</option><option value="all">Only cards matching both views</option></select></label>
    <label className="block text-xs text-text-secondary">Save result<select className="select mt-1 w-full" value={destination} onChange={event => setDestination(event.target.value)}><option value="new">Create a new merged view</option><option value="update">Update the selected view</option></select></label>
    {destination === 'new' && <label className="block text-xs text-text-secondary">Merged view name<input className="input mt-1 w-full" maxLength={80} value={name} required onChange={event => setName(event.target.value)} /></label>}
    <p className="text-xs text-text-muted">The result stays live. Duplicate printing/language/variant/grade combinations appear once.</p>
    <button type="submit" className="btn-primary w-full" disabled={!target || !operation || destination === 'new' && !name.trim() || save.isPending}>{save.isPending ? 'Merging...' : 'Merge views'}</button>
  </form></Modal>
}

function ShareLink({ share, onClose }) {
  const [copied, setCopied] = useState(false)
  return <Modal isOpen title={share.cart ? 'Cart snapshot link & QR code' : 'Live view link & QR code'} size="md" onClose={onClose}><div className="space-y-4 p-4 sm:p-5">
    <p className="text-xs text-text-secondary">{share.cart ? 'A fixed snapshot: one copy per matching variant/grade. No purchase costs, notes or ownership are shared. Opening it replaces a guest session cart; an admin sees a separate cart window.' : 'Cards and prices update live. Public links show public catalogue cards from published sources. Recipients can import a copy or merge these filters with their views. Source binders and graded collections must remain published.'}</p>
    <label className="block text-xs text-text-secondary">{share.cart ? 'Cart link' : 'Live view link'}<input className="input mt-1 w-full text-xs" readOnly value={share.url} onFocus={event => event.target.select()} /></label>
    <button type="button" className="btn-primary w-full" onClick={async () => { try { await navigator.clipboard.writeText(share.url); setCopied(true) } catch { toast.error('Copy the link from the field above') } }}><Copy size={16} /> {copied ? 'Copied' : 'Copy link'}</button>
    <a className="btn-ghost w-full" href={share.url} target={share.admin ? '_blank' : undefined} rel="noopener noreferrer">{share.cart ? 'Open cart snapshot' : 'Open live view'}</a>
    <p className="text-xs text-text-muted">{share.expires_at ? `Link expires ${new Date(share.expires_at).toLocaleDateString()}.` : 'No automatic expiry.'}</p>
    <ChecklistQrCode url={share.url} name={share.name} filename={share.cart ? 'view-cart-qr.png' : 'saved-view-qr.png'} description={share.cart ? 'Scan to open this cart snapshot.' : 'Scan to open this live view.'} />
  </div></Modal>
}

function ViewResults({ view, admin }) {
  const { currency, settings } = useSettings()
  const signature = JSON.stringify(view.definition)
  const [selectedShopId, setSelectedShopId] = useState(null)
  const [selectedFilterLabel, setSelectedFilterLabel] = useState(null)
  const pageScope = `${signature}:${selectedShopId ?? ''}:${selectedFilterLabel ?? ''}`
  const [position, setPosition] = useState({ scope: null, page: 1 })
  const page = position.scope === pageScope ? position.page : 1
  const setPage = next => setPosition({ scope: pageScope, page: next })

  useEffect(() => {
    setSelectedShopId(null)
    setSelectedFilterLabel(null)
  }, [signature])

  const { data, isPending, isFetching, isError, error, refetch } = useQuery({
    queryKey: ['saved-view-results', signature, page, admin, currency, settings.fx_rate_type, settings.cross_language_price_fallback, selectedShopId, selectedFilterLabel],
    queryFn: ({ signal }) => resolveSavedView(view.definition, page, 36, signal, 'all', [], {
      shop_id: selectedShopId,
      filter_label: selectedFilterLabel,
    }),
    retry: false,
    placeholderData: (previous, query) => query?.queryKey[1] === signature ? previous : undefined,
    refetchInterval: 30000,
  })
  const summary = useQuery({
    queryKey: ['saved-view-summary', signature, admin, currency, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: ({ signal }) => summarizeSavedView(view.definition, signal),
    retry: false,
    refetchInterval: 30000,
  })
  const rows = (isError ? [] : data?.items || []).map(row => ({ ...row, id: row.key }))
  const details = useCatalogueDetailNavigation({ cards: rows, data, page, pageSize: 36, setPage, fetching: isFetching, error: isError })
  const preview = useCatalogueDetailNavigation({ cards: rows, data, page, pageSize: 36, setPage, fetching: isFetching, error: isError })
  const pages = Math.max(1, Math.ceil((data?.total || 0) / 36))
  useEffect(() => { if (data && !isFetching && !isError && page > pages) setPage(pages) }, [data, isFetching, isError, page, pages])
  const pagination = position => <Pagination label="Saved view" position={position} page={page} pages={pages} onChange={setPage} disabled={isFetching} />
  const showFilterTag = hasMultipleIncludeFilters(view.definition)
  const shopSummary = summary.data?.shop_summary || null
  const filterLabels = summary.data?.filter_labels || []
  const byShop = shopSummary?.by_shop || []

  return <section className="space-y-4" aria-label="Live view cards">
    <div className={`grid min-w-0 grid-cols-1 gap-3 ${shopSummary ? 'sm:grid-cols-3' : 'min-[360px]:grid-cols-2'}`} aria-label="View summary">
      <div className="min-w-0 rounded-xl border border-border bg-bg-card p-4">
        <p className="mb-2 text-xs text-text-muted">Cards</p>
        <p className="text-2xl font-bold tabular-nums" aria-label="View card count">
          {isPending ? <LoadingIndicator compact label="Counting view cards" /> : isError ? 'Unavailable' : data?.total ?? 0}
        </p>
        {(selectedShopId != null || selectedFilterLabel) && summary.data && (
          <p className="mt-1 text-[11px] text-text-muted">of {summary.data.card_count} total in view</p>
        )}
      </div>
      <div className="min-w-0 rounded-xl border border-border bg-bg-card p-4" aria-label="View estimated price" title="Estimated catalogue market value of every matching card in the entire view">
        <p className="mb-2 text-xs text-text-muted">{shopSummary ? 'Market value' : 'Estimated value'}</p>
        {summary.isPending ? <LoadingIndicator compact label="Calculating view estimate" /> : summary.isError ? <button type="button" className="btn-ghost text-xs" onClick={() => summary.refetch()}>Retry estimate</button> : <PriceValue quote={summary.data?.total_quote} className="card-price-highlight text-xl" unpriced="Unknown" />}
        {summary.data?.unpriced_count > 0 && !summary.isError && <p className="mt-1 text-[11px] text-text-muted">{summary.data.unpriced_count} unpriced</p>}
      </div>
      {shopSummary && (
        <div className="min-w-0 rounded-xl border border-green/35 bg-bg-card p-4" aria-label="Shop total estimate" title="Sum of the lowest matching shop offer price per card">
          <p className="mb-2 flex items-center gap-1.5 text-xs text-green">
            <Store size={13} aria-hidden="true" /> Shop total
          </p>
          <PriceValue quote={shopSummary.total_quote} className="card-price-highlight text-xl" unpriced="Unknown" />
          <p className="mt-1 text-[11px] text-text-muted">
            {shopSummary.available_count} of {shopSummary.total_count} stocked across {byShop.length} shop{byShop.length === 1 ? '' : 's'}
          </p>
        </div>
      )}
    </div>

    {byShop.length > 0 && (
      <div className="space-y-1.5 rounded-xl border border-border bg-bg-card p-3" aria-label="Breakdown by shop">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold text-text-secondary">By shop (click to view one seller's bundle)</p>
          {selectedShopId != null && (
            <button type="button" className="text-[11px] font-semibold text-blue hover:underline" onClick={() => setSelectedShopId(null)}>
              Show all shops
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter view by shop">
          <button
            type="button"
            aria-pressed={selectedShopId === null}
            onClick={() => setSelectedShopId(null)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
              selectedShopId === null
                ? 'border-green bg-green/15 text-text-primary'
                : 'border-border bg-bg-elevated text-text-secondary hover:text-text-primary'
            }`}
          >
            All shops ({shopSummary.available_count})
          </button>
          {byShop.map(shop => {
            const active = selectedShopId === shop.shop_id
            return (
              <button
                key={shop.shop_id}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedShopId(active ? null : shop.shop_id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                  active
                    ? 'border-green bg-green/15 text-text-primary'
                    : 'border-border bg-bg-elevated text-text-secondary hover:text-text-primary'
                }`}
              >
                {shop.is_favorite && <Star size={11} className="shrink-0 fill-current text-yellow" aria-hidden="true" />}
                <ShopIcon icon={shop.shop_icon} size={13} />
                <span className="font-semibold">{shop.shop_name}</span>
                <span className="text-[11px] text-text-muted">· {shop.card_count}</span>
                <span className="font-bold text-green tabular-nums">
                  <PriceValue quote={shop.total_quote} unpriced="" />
                </span>
              </button>
            )
          })}
        </div>
      </div>
    )}

    {filterLabels.length > 1 && (
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by source block">
        <span className="mr-1 text-xs font-semibold text-text-secondary">Filter:</span>
        <button
          type="button"
          aria-pressed={selectedFilterLabel === null}
          onClick={() => setSelectedFilterLabel(null)}
          className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
            selectedFilterLabel === null
              ? 'border-brand-red bg-brand-red/15 text-text-primary'
              : 'border-border bg-bg-elevated text-text-secondary hover:text-text-primary'
          }`}
        >
          All filters
        </button>
        {filterLabels.map(lbl => {
          const active = selectedFilterLabel === lbl
          return (
            <button
              key={lbl}
              type="button"
              aria-pressed={active}
              onClick={() => setSelectedFilterLabel(active ? null : lbl)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                active
                  ? 'border-brand-red bg-brand-red/15 text-text-primary'
                  : 'border-border bg-bg-elevated text-text-secondary hover:text-text-primary'
              }`}
            >
              {lbl}
            </button>
          )
        })}
      </div>
    )}

    {isFetching && !isPending && <LoadingIndicator compact label="Updating live view" />}
    {isError && <div><p role="alert" className="text-sm text-brand-red">{errorMessage(error)}</p><button type="button" className="btn-ghost" onClick={() => refetch()}>Try again</button></div>}
    {pagination('top')}
    {isPending ? <LoadingIndicator label="Loading live view" /> : <div data-testid="saved-view-grid" aria-busy={isFetching} className={`grid auto-rows-fr grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 ${isFetching ? 'opacity-60' : ''}`}>{rows.map(row => <article key={row.key} data-ownership={checklistOwnership(row)} className="checklist-card card-summary-container flex min-w-0 flex-col rounded-xl border border-border bg-bg-card p-2">
      <button type="button" className="block w-full cursor-zoom-in" aria-label={`Enlarge ${row.card.name} ${row.variant} image`} onClick={() => preview.open(row)}><LoadingImage className="card-grid-image" src={resolveChecklistImageUrl(row)} alt={`${row.card.name} ${row.variant}`} loading="lazy" /></button>
      <CardSummary
        className="my-3"
        card={row.card}
        availability={row.is_hidden ? [] : row.availability}
        shopAvailability={row.is_hidden ? [] : row.shop_availability}
        variants={[{ key: row.variant_key, name: row.variant }]}
        detail={showFilterTag && row.filter_label ? row.filter_label : undefined}
        onNameClick={() => details.open(row)}
        price={<ViewCardPrices quote={row.price_quote} shopAvailability={row.is_hidden ? [] : row.shop_availability} />}
        accessory={row.kind === 'graded' ? <span className="badge-yellow text-[10px]">{row.company} {Number(row.grade)}</span> : row.is_hidden ? <span className="badge-gray text-[10px]">Hidden</span> : null}
      />
      {!row.card.is_custom && !row.is_custom_variant && <CartAddButton className="mt-auto min-h-11" card={row.card} variantKey={row.variant_key} condition={row.kind === 'graded' ? row : undefined} />}
    </article>)}</div>}
    {!isPending && !isError && !rows.length && <p className="py-8 text-center text-sm text-text-muted">No cards match this view.</p>}
    {pagination('bottom')}
    {details.card && <PublicCardDetails privateAccess={admin} card={details.card.card} initialVariantKey={details.card.variant_key} cartEntry={details.card.kind === 'graded' ? details.card : undefined} navigation={details.navigation} onClose={details.close} />}
    {preview.card && <ImageZoomOverlay src={resolveChecklistImageUrl(preview.card, 'large')} alt={`${preview.card.card.name} ${preview.card.variant}`} navigation={preview.navigation} onClose={preview.close} caption={<PriceValue quote={preview.card.price_quote} />} />}
  </section>
}

export default function SavedViews() {
  const store = useSavedViews()
  const cart = useShoppingCart()
  const { viewId, token } = useParams()
  const navigate = useNavigate()
  const confirm = useConfirmDialog()
  const [editor, setEditor] = useState(null)
  const [merging, setMerging] = useState(false)
  const [link, setLink] = useState(null)
  const shared = useQuery({ queryKey: ['shared-saved-view', token, store.admin], queryFn: () => getSharedSavedView(token), enabled: Boolean(token), retry: false, refetchInterval: 30000 })
  const current = token ? shared.isError ? null : shared.data : [...store.views, ...store.publishedViews].find(view => view.id === viewId)
  const readOnly = Boolean(current?.read_only)
  const adoption = useMutation({ mutationFn: () => adoptSavedView(token), onSuccess: async view => { await store.retry(); navigate(`/views/${view.id}`) }, onError: error => toast.error(errorMessage(error)) })
  const saved = view => { setEditor(null); setMerging(false); navigate(`/views/${view.id}`) }
  const addToCart = useMutation({ mutationFn: async () => {
    let items
    try { items = await getSavedViewCartItems(current.definition) }
    catch (error) { toast.error(errorMessage(error)); throw error }
    await cart.mergeItems(items)
  } })
  const share = useMutation({ mutationFn: async cart => {
    const result = cart ? await savedViewCartSnapshot(current.definition) : await shareSavedView({ name: current.name, definition: current.definition, ...(store.admin && !token ? { view_id: current.id } : {}) })
    return { ...result, cart, admin: store.admin, name: current.name, url: new URL(cart ? `/cart/share/${result.token}` : `/views/share/${result.token}`, window.location.origin).toString() }
  }, onSuccess: setLink, onError: error => toast.error(errorMessage(error)) })
  useEffect(() => { setEditor(null); setMerging(false); setLink(null); addToCart.reset() }, [viewId, token])
  return <div className="space-y-5 pb-20">
    <ChecklistNav />
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4"><div className="min-w-0"><h1 className="break-words text-2xl font-bold">{current?.name || 'Saved views'}</h1><p className="mt-2 text-xs text-text-muted">{store.admin ? 'Your saved views stay with your account.' : 'Your views stay for this browser session.'} Live filters update with catalogue data, prices and ownership.</p>{current && <SavedViewMetadata view={current} admin={store.admin} />}</div><button type="button" className="btn-primary" onClick={() => setEditor({})}><Plus size={16} /> New view</button></header>
    {store.loading && <LoadingIndicator label="Loading saved views" />}
    {store.error && <div><p role="alert" className="text-brand-red">Saved views could not be loaded.</p><button type="button" className="btn-ghost" onClick={() => store.retry()}>Try again</button></div>}
    {token && shared.isPending && <LoadingIndicator label="Opening shared view" />}
    {token && shared.isError && <p role="alert" className="text-brand-red">This view link is unavailable, expired, or its source is no longer published.</p>}
    {viewId && !store.loading && !current && !store.error && <p role="alert" className="text-brand-red">This view is unavailable or hidden.</p>}
    {current && <>
      <div className="flex flex-wrap gap-2" aria-label="Saved view actions">
        <button type="button" className="btn-ghost min-h-11 cart-add-button" disabled={addToCart.isPending || cart.busy || cart.loading || cart.error} onClick={() => addToCart.mutate()} title="Add matching copies across all pages. Matching quantities combine; existing buy prices and your cart percentage are kept."><ShoppingCart size={16} /> {addToCart.isPending ? 'Adding view...' : 'Add view to cart'}</button>
        {!token && !readOnly && <ViewFavorite view={current} store={store} />}
        {!token && <ViewVisibility view={current} store={store} />}
        {!token && !readOnly && <button type="button" className="btn-ghost" onClick={() => setEditor(current)}><Pencil size={16} /> Edit filters</button>}
        {!token && !readOnly && <button type="button" className="btn-ghost" onClick={() => setEditor({ name: `${current.name} (copy)`.slice(0, 80), definition: structuredClone(current.definition) })}><Copy size={16} /> Duplicate</button>}
        {token && store.admin && current.creator_type === 'public' && <button type="button" className="btn-ghost" disabled={adoption.isPending} onClick={async () => { if (await confirm({ title: 'Adopt public view?', message: 'Save this view to your admin account and take control of its existing link. Hiding the view will also disable that link.', confirmLabel: 'Adopt view' })) adoption.mutate() }}>Adopt public view</button>}
        {(token || readOnly) && <button type="button" className="btn-primary" onClick={() => setEditor({ name: `${current.name} copy`.slice(0, 80), definition: current.definition })}><Download size={16} /> Import view</button>}
        <button type="button" className="btn-ghost" disabled={!store.views.some(view => view.id !== current.id)} onClick={() => setMerging(true)}><Merge size={16} /> Merge view</button>
        <button type="button" className="btn-ghost" disabled={share.isPending} onClick={() => share.mutate(false)}><Share2 size={16} /> Share live view</button>
        <button type="button" className="btn-ghost" disabled={share.isPending} onClick={() => share.mutate(true)}><ShoppingCart size={16} /> Share as cart</button>
        {!token && !readOnly && <button type="button" className="btn-ghost text-brand-red" onClick={async () => { if (await confirm({ title: 'Delete saved view?', message: 'Delete these saved filters? Cards and ownership stay unchanged. Live links to this admin view will stop working.', confirmLabel: 'Delete view', destructive: true })) { try { await store.remove(current); navigate('/views') } catch (error) { toast.error(errorMessage(error)) } } }}><Trash2 size={16} /> Delete view</button>}
        {share.isPending && <LoadingIndicator compact label="Creating link" />}
      </div>
      {addToCart.isError && <p role="alert" className="text-sm text-brand-red">{errorMessage(addToCart.error)}</p>}
      <ViewResults key={token || viewId} admin={store.admin} view={current} />
    </>}
    {!store.admin && store.publishedViews.length > 0 && <section className="space-y-3" aria-label="Published views"><h2 className="text-lg font-semibold">Published views</h2><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{store.publishedViews.map(view => <Link key={view.id} to={`/views/${view.id}`} className={`flex min-w-0 items-start gap-3 rounded-xl border bg-bg-card p-4 hover:border-brand-red ${view.id === viewId ? 'border-brand-red' : view.is_favorite ? 'border-yellow/45' : 'border-border'}`}>{view.is_favorite ? <Star size={18} className="mt-0.5 shrink-0 fill-current text-yellow" aria-hidden="true" /> : <Bookmark size={18} className="mt-0.5 shrink-0 text-yellow" aria-hidden="true" />}<div className="min-w-0"><span className="break-words text-sm font-semibold">{view.name}</span><SavedViewMetadata view={view} /></div></Link>)}</div></section>}
    <section className="space-y-3" aria-label="Your saved views"><h2 className="text-lg font-semibold">Your saved views</h2><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{store.views.map(view => <article key={view.id} className="flex min-w-0 items-start gap-1"><Link to={`/views/${view.id}`} className={`flex min-w-0 flex-1 items-start gap-3 rounded-xl border bg-bg-card p-4 hover:border-brand-red ${view.id === viewId ? 'border-brand-red' : view.is_favorite ? 'border-yellow/45' : 'border-border'}`}><Bookmark size={18} className="mt-0.5 shrink-0 text-yellow" aria-hidden="true" /><div className="min-w-0"><span className="break-words text-sm font-semibold">{view.name}</span><SavedViewMetadata view={view} admin={store.admin} /></div></Link><div className="flex shrink-0 flex-col gap-1"><ViewFavorite view={view} store={store} /><ViewVisibility view={view} store={store} /></div></article>)}</div>{!store.loading && !store.error && !store.views.length && <p className="text-sm text-text-muted">Save the filters on Card Search or a card list, or create your first view here.</p>}</section>
    {editor && <ViewEditor view={editor} store={store} onClose={() => setEditor(null)} onSaved={saved} />}
    {merging && current && <MergeView current={current} store={store} onClose={() => setMerging(false)} onSaved={saved} />}
    {link && <ShareLink share={link} onClose={() => setLink(null)} />}
  </div>
}

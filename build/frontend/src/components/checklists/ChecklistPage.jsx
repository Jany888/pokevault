import { useDetailSequence } from '../../hooks/useDetailSequence'
import PublicCardDetails from './PublicCardDetails'
import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowLeftRight, Download, EyeOff, Plus, Printer, Search, Share2, Trash2, ZoomIn } from 'lucide-react'
import toast from 'react-hot-toast'
import { bulkChecklistEntries, deleteChecklistEntry, getApiErrorMessage, getChecklist, getOfficialCollection, openOfficialCollection } from '../../api/client'
import { useAuth } from '../../contexts/AuthContext'
import { useSettings } from '../../contexts/SettingsContext'
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext'
import { resolveChecklistImageUrl } from '../../utils/imageUrl'
import { invalidateChecklistState } from '../../utils/queryInvalidation'
import ChecklistNav from './ChecklistNav'
import SaveViewButton from './SaveViewButton'
import CataloguePicker from './CataloguePicker'
import OwnershipButton from '../ui/OwnershipButton'
import QuantityInput from '../ui/QuantityInput'
import HelpTooltip from '../ui/HelpTooltip'
import ImageOverrideEditor from './ImageOverrideEditor'
import ReplaceImageButton from '../card-system/ReplaceImageButton'
import { ListCoverAction, ListCoverImage } from './ListCover'
import ImageZoomOverlay from '../ImageZoomOverlay'
import PriceValue from '../PriceValue'
import CartAddButton from '../cart/CartAddButton'
import CardSummary from '../card-system/CardSummary'
import ShareChecklistLink from './ShareChecklistLink'
import CollectionProgress from './CollectionProgress'
import ProxyGenerator from './ProxyGenerator'
import CollectionExportDialog from './CollectionExportDialog'
import VariantPicker from './VariantPicker'
import { checklistOwnership, checklistShareUrl, hasTradeCopies, matchesChecklistStatus, normalizeChecklistStatus, tradeCopies } from '../../utils/checklistFilters'
import { CARD_SORT_OPTIONS, normalizeCardSort, sortChecklistEntries } from '../../utils/checklistSorting'
import { useChecklistQuantitySaves } from '../../hooks/useChecklistQuantitySaves'
import TradeBinderBadge from './TradeBinderBadge'
import BinderPlannerView from '../binder-planner/BinderPlannerView'
import { useCardSelection } from '../../hooks/useCardSelection'
import SelectionToolbar from '../card-system/SelectionToolbar'
import SelectionButton from '../ui/SelectionButton'
import LoadingIndicator from '../ui/LoadingIndicator'
import LoadingImage from '../ui/LoadingImage'
import { useShoppingCart } from '../../contexts/ShoppingCartContext'
import CardRangeFilter from '../ui/CardRangeFilter'
import { matchesRange, rangeState } from '../../utils/cardRanges'

function Entry({ entry, editable, collection, binder, trade, busy, onUpdate, onRemove, onEditImage, onPreview, onDetails, selection }) {
  const ownership = checklistOwnership(entry)
  const complete = ownership === 'owned'
  return (
    <article {...selection.bind(`${entry.card.id}:${entry.variant_key}`, entry)} style={{ WebkitTouchCallout: 'none' }} className={`checklist-card card-summary-container relative flex h-full min-w-0 flex-col rounded-lg border p-2 ${selection.has(`${entry.card.id}:${entry.variant_key}`) ? 'outline outline-2 outline-offset-2 outline-brand-red' : ''}`} data-ownership={ownership}>
      {selection.active && <div className="absolute left-2 top-2 z-10"><SelectionButton compact label={`Select ${entry.card.name} ${entry.variant}`} selected={selection.has(`${entry.card.id}:${entry.variant_key}`)} onClick={() => selection.toggle(`${entry.card.id}:${entry.variant_key}`, entry)} /></div>}
      {editable && collection && <ReplaceImageButton className="absolute right-2 top-2 z-10 bg-bg-card/90" label={`Replace ${entry.card.name} ${entry.variant} image`} onClick={onEditImage} />}
      <button type="button" onClick={onPreview} aria-label={`Enlarge ${entry.card.name} ${entry.variant} image`}
        title="Enlarge image" className="group relative block w-full cursor-zoom-in rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-red">
        <LoadingImage src={resolveChecklistImageUrl(entry)} alt={`${entry.card.name} ${entry.variant}`} loading="lazy" className="card-grid-image" />
        <span aria-hidden="true" className="absolute bottom-1 right-1 rounded-full border border-border bg-bg/90 p-1 text-text-secondary transition-colors group-hover:text-text-primary"><ZoomIn size={14} /></span>
      </button>
      <CardSummary className="my-3" card={entry.card} availability={entry.owned_quantity > 0 || entry.is_hidden ? [] : entry.availability} shopAvailability={entry.is_hidden ? [] : entry.shop_availability} variants={[{ key: entry.variant_key, name: entry.variant, type: entry.variant_details?.type, is_custom: entry.is_custom_variant }]} onNameClick={onDetails} nameLabel={`View ${entry.card.name} ${entry.variant} card details`}
        price={<PriceValue className="card-price-highlight" amount={entry.price} quote={entry.price_quote} currency={entry.currency} />} />
      {!trade && <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="checklist-ownership-label font-semibold">{complete ? 'Owned' : ownership === 'partial' ? 'Partly owned' : 'Missing'}</span>
        {collection && entry.is_hidden && <span className="badge-gray gap-1 border border-border"><EyeOff size={12} aria-hidden="true" /> Hidden</span>}
        {collection && hasTradeCopies(entry) && <span className="badge-blue gap-1 border border-blue/30" title={`You own ${entry.owned_quantity} copies of this variant. Extra copies are available for trade.`}>
          <ArrowLeftRight size={12} aria-hidden="true" /> Trade: {tradeCopies(entry)}
        </span>}
      </div>}
      <div className="checklist-card-actions border-t border-border pt-2" data-collection={collection}>
        <div className={editable && collection ? 'collection-cart-quantity' : ''}>
          {!entry.is_custom_variant && <CartAddButton card={entry.card} variantKey={entry.variant_key} />}
          {editable && collection && <div className="min-w-0 space-y-1 text-[11px] text-text-muted"><div className="flex items-center gap-1"><span>Owned copies</span><HelpTooltip label="Owned copies">How many copies of this variant you own, from 0 to 99. One copy counts toward collection progress; extra copies are marked For Trade.</HelpTooltip></div>
            <QuantityInput compact min={0} max={99} value={entry.owned_quantity} disabled={busy}
              label={`${entry.card.name} ${entry.variant} owned copies`} onChange={quantity => onUpdate({ owned_quantity: quantity })}
              onInvalid={() => toast.error('Owned copies must be between 0 and 99')} />
          </div>}
        </div>
      {editable ? <>
        {trade && <div className="min-w-0 space-y-1 text-[11px] text-text-muted"><p>Copies owned</p><QuantityInput compact min={1} max={99} value={entry.owned_quantity} disabled={busy}
          label={`${entry.card.name} ${entry.variant} owned copies`} onChange={quantity => onUpdate({ owned_quantity: quantity, required_quantity: quantity })} /></div>}
        {!collection && !trade && <div className="grid gap-2 sm:grid-cols-2">
          <div className="min-w-0 space-y-1 text-[11px] text-text-muted"><div className="flex min-h-5 items-center gap-1"><span>Copies</span><HelpTooltip label="Copies">How many copies of this card variant you want in this binder or deck. This is the target for its collection progress; increasing it does not add owned cards.</HelpTooltip></div>
            <QuantityInput compact min={binder ? 1 : Math.max(1, entry.owned_quantity)} max={99} value={entry.required_quantity} disabled={busy}
              label={`${entry.card.name} ${entry.variant} required copies`} onChange={quantity => onUpdate({ required_quantity: quantity })}
              onInvalid={() => toast.error(binder ? 'Copies must be between 1 and 99' : 'Copies must be 1-99 and cannot be lower than owned copies')} />
          </div>
          <div className="min-w-0 space-y-1 text-[11px] text-text-muted"><div className="flex min-h-5 items-center gap-1"><span>Owned</span><HelpTooltip label="Owned copies">{binder ? 'How many copies of this variant you own in this binder, from 0 to 99. Copies above the target are available to other lists; a Trade Binder offers every owned copy. This does not change ownership in your other lists.' : 'How many copies of this card variant you actually own in this list, from zero up to Copies. This does not change ownership in your other binders, decks, or collections.'}</HelpTooltip></div>
            <QuantityInput compact min={0} max={binder ? 99 : entry.required_quantity} value={entry.owned_quantity} disabled={busy}
              label={`${entry.card.name} ${entry.variant} owned copies`} onChange={quantity => onUpdate({ owned_quantity: quantity })}
              onInvalid={() => toast.error(collection || binder ? 'Owned copies must be between 0 and 99' : 'Owned copies must be between zero and required copies')} />
          </div>
        </div>}
        {!collection && <div className="card-utility-actions">
          {!trade && <OwnershipButton compact className="min-w-0 flex-1" ownedQuantity={entry.owned_quantity} requiredQuantity={entry.required_quantity} disabled={busy}
            label={`Own ${entry.card.name} ${entry.variant}`} onChange={quantity => onUpdate({ owned_quantity: quantity })} />}
          <ReplaceImageButton label={`Replace ${entry.card.name} ${entry.variant} image`} onClick={onEditImage} />
          <button type="button" className="btn-ghost card-icon-button text-red-500" disabled={busy}
            title="Remove entry" aria-label={`Remove ${entry.card.name} ${entry.variant}`} onClick={onRemove}><Trash2 size={15} /></button>
        </div>}
      </> : <p className="text-xs text-text-secondary">{trade ? `${entry.owned_quantity} ${entry.owned_quantity === 1 ? 'copy' : 'copies'}` : collection ? `Owned ${entry.owned_quantity} ${entry.owned_quantity === 1 ? 'copy' : 'copies'}` : `Owned ${entry.owned_quantity}/${entry.required_quantity}`}</p>}
      </div>
    </article>
  )
}

export default function ChecklistPage() {
  const { binderId, deckId, setId } = useParams()
  const listId = binderId || deckId
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { user } = useAuth()
  const { pricePrimaryField, currency, settings } = useSettings()
  const queryClient = useQueryClient()
  const confirmDialog = useConfirmDialog()
  const search = searchParams.get('card_q') || ''
  const requestedStatus = normalizeChecklistStatus(searchParams.get('status'), { collection: Boolean(setId) })
  const sort = normalizeCardSort(searchParams.get('card_sort'), setId ? 'number_asc' : 'release_desc')
  const minPrice = setId ? searchParams.get('min_price') || '' : '', maxPrice = setId ? searchParams.get('max_price') || '' : ''
  const minNumber = setId ? searchParams.get('min_number') || '' : '', maxNumber = setId ? searchParams.get('max_number') || '' : ''
  const priceRange = rangeState(minPrice, maxPrice), numberRange = rangeState(minNumber, maxNumber, 'number')
  const [sharing, setSharing] = useState(false)
  const [generatingProxies, setGeneratingProxies] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [viewTab, setViewTab] = useState('list')
  const setFilter = (key, value, replace = false) => setSearchParams(previous => {
    const next = new URLSearchParams(previous)
    if (!value || key === 'status' && value === (setId ? 'collection' : 'all')) next.delete(key)
    else next.set(key, value)
    return next
  }, { replace })
  const [showPicker, setShowPicker] = useState(false)
  const [editingImage, setEditingImage] = useState(null)
  useEffect(() => { setSharing(false); setGeneratingProxies(false); setExporting(false); setViewTab('list'); detailSequence.close(); previewSequence.close() }, [setId, listId])
  const queryKey = ['checklists', setId ? 'official' : 'detail', setId || listId, Boolean(user), pricePrimaryField, currency, settings.fx_rate_type, settings.cross_language_price_fallback]
  const { data, isLoading, isError } = useQuery({
    queryKey,
    queryFn: () => setId
      ? user ? openOfficialCollection(setId, { price_field: pricePrimaryField }) : getOfficialCollection(setId, { price_field: pricePrimaryField })
      : getChecklist(listId, { price_field: pricePrimaryField }),
    retry: false,
    staleTime: 30000,
    refetchInterval: user ? false : 30000,
  })
  const list = isError ? null : data?.list
  const trade = Boolean(list?.is_trade_binder)
  const status = trade ? 'all' : requestedStatus
  const quantitySaves = useChecklistQuantitySaves(list?.id)
  const selection = useCardSelection(`checklist:${setId || listId}`)
  const cart = useShoppingCart()
  const [selectionBusy, setSelectionBusy] = useState(false)
  const bulk = async action => {
    if (['remove', 'missing'].includes(action) && !await confirmDialog({ title: action === 'remove' ? 'Remove selected cards' : 'Mark selected cards missing',
      message: `${selection.count} selected variants will ${action === 'remove' ? 'be removed from this list' : 'have zero owned copies'}. Other lists stay unchanged.`, confirmLabel: 'Confirm', destructive: true })) return
    setSelectionBusy(true)
    try {
      if (!await quantitySaves.flush()) return
      await bulkChecklistEntries(list.id, selection.items.map(entry => entry.id), action)
      selection.clear()
      await invalidateChecklistState(queryClient)
      toast.success('Selected cards updated')
    } catch (error) { toast.error(getApiErrorMessage(error)) } finally { setSelectionBusy(false) }
  }
  const removeMutation = useMutation({
    mutationFn: entryId => deleteChecklistEntry(list.id, entryId),
    onSuccess: async () => { await invalidateChecklistState(queryClient) },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const entries = isError ? [] : (data?.entries || []).map(entry => quantitySaves.drafts[entry.id] ? { ...entry, ...quantitySaves.drafts[entry.id] } : entry)
  const activeEntries = entries.filter(entry => !setId || !entry.is_hidden)
  const searched = entries.filter(entry => {
    const term = search.trim().toLowerCase()
    return (!term || `${entry.card.name} ${entry.card.number} ${entry.variant}`.toLowerCase().includes(term))
      && matchesRange(entry.price_quote ? entry.price_quote.amount : entry.price, priceRange)
      && matchesRange(entry.card.number, numberRange, 'number')
  })
  const filtered = sortChecklistEntries(searched.filter(entry => matchesChecklistStatus(entry, status)), sort)
  const previewSequence = useDetailSequence(filtered, entry => `${entry.card.id}:${entry.variant_key}`)
  const detailSequence = useDetailSequence(filtered, entry => `${entry.card.id}:${entry.variant_key}`)
  const previewEntry = previewSequence.selected
  const detailEntry = detailSequence.selected
  const ownedCount = searched.filter(entry => matchesChecklistStatus(entry, 'owned')).length
  const missingCount = searched.filter(entry => matchesChecklistStatus(entry, 'missing')).length
  const tradeCount = searched.filter(entry => matchesChecklistStatus(entry, 'for_trade')).length
  const hiddenCount = searched.filter(entry => matchesChecklistStatus(entry, 'hidden')).length
  const allCount = searched.filter(entry => matchesChecklistStatus(entry, 'all')).length
  const collectionCount = searched.filter(entry => matchesChecklistStatus(entry, 'collection')).length
  const viewTotal = status === 'hidden' ? entries.length - activeEntries.length : status === 'all' ? entries.length : activeEntries.length
  const filteredOwned = filtered.reduce((total, entry) => total + entry.owned_quantity, 0)
  const filteredMissing = filtered.reduce((total, entry) => total + (entry.is_hidden ? 0 : Math.max(0, entry.required_quantity - entry.owned_quantity)), 0)
  const owned = entries.reduce((total, entry) => total + entry.owned_quantity, 0)
  const collected = activeEntries.reduce((total, entry) => total + Math.min(entry.owned_quantity, entry.required_quantity), 0)
  const required = activeEntries.reduce((total, entry) => total + entry.required_quantity, 0)
  const value = entries.reduce((total, entry) => total + entry.owned_value, 0)
  const missingValue = entries.reduce((total, entry) => total + entry.missing_value, 0)
  const shareable = list && (setId || list.type === 'binder')

  return <div className="space-y-5 pb-20">
    <ChecklistNav />
    <header aria-label="Checklist summary" className="flex min-w-0 flex-col items-stretch gap-4 border-b border-border pb-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="min-w-0 w-full lg:w-auto lg:flex-1">
        <button type="button" className="btn-ghost mb-2 px-0" onClick={() => {
          if (!setId) return navigate(deckId ? '/decks' : '/binders')
          const next = new URLSearchParams(searchParams)
          next.delete('status')
          next.delete('card_q')
          next.delete('card_sort')
          for (const key of ['min_price', 'max_price', 'min_number', 'max_number']) next.delete(key)
          if (!next.has('lang') && entries[0]?.card?.lang) next.set('lang', entries[0].card.lang)
          const query = next.toString()
          navigate(`/collection${query ? `?${query}` : ''}`)
        }}><ArrowLeft size={16} /> {setId ? 'Collections' : deckId ? 'Decks' : 'Binders'}</button>
        <div className="flex items-center gap-4">
          {list?.image_url && <ListCoverImage list={list} className="h-16 w-16 sm:h-20 sm:w-20" />}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="min-w-0 break-words text-2xl font-bold">{list?.name || (isLoading ? 'Loading...' : 'Checklist')}</h1>
            {list?.is_trade_binder && <TradeBinderBadge className="shrink-0" />}
          </div>
        </div>
        {list && !trade && <CollectionProgress name={list.name} ownedQuantity={collected} requiredQuantity={required} className="mb-2 mt-3 max-w-lg" />}
        {list && <div aria-label={trade ? 'Trade Binder totals' : undefined} className="mt-2 flex flex-wrap items-center gap-2 text-sm text-text-muted"><span>{trade ? `${owned} ${owned === 1 ? 'card' : 'cards'} · ${entries.length} ${entries.length === 1 ? 'variant' : 'variants'} · Estimated value:` : setId ? `${collected}/${required} variants collected · ${owned} owned ${owned === 1 ? 'copy' : 'copies'} ·` : `${owned}/${required} owned ·`}</span><PriceValue className="card-price-highlight" amount={value} quote={list.owned_value_quote} currency={data.currency || list.currency} />{!trade && <span className="text-xs">Missing: <PriceValue amount={missingValue} quote={list.missing_value_quote} currency={data.currency || list.currency} /></span>}{trade && list.unpriced_owned_quantity > 0 && <span className="text-xs text-yellow">{list.unpriced_owned_quantity} copies unpriced</span>}</div>}
        {list?.type === 'deck' && <p className="mt-1 text-xs text-text-secondary">{list.format} · {required}/{list.target_size} cards</p>}
      </div>
      <div aria-label="Checklist actions" className="grid w-full min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center lg:max-w-[55%] lg:justify-end [&>button]:min-w-0 [&>button]:justify-center [&>button]:px-2 [&>button]:text-xs sm:[&>button]:text-sm [&_svg]:shrink-0">
        {list && <ListCoverAction list={list} />}
        {list && <button type="button" className="btn-ghost" disabled={!entries.length} onClick={() => setGeneratingProxies(true)}><Printer size={16} /> Generate proxies</button>}
        {setId && list && <button type="button" className="btn-ghost" disabled={!entries.length || isLoading || isError || selectionBusy || quantitySaves.saving} onClick={async () => { if (await quantitySaves.flush()) setExporting(true) }}><Download size={16} /> Export cards</button>}
        {shareable && <button type="button" className="btn-ghost" onClick={() => setSharing(true)}><Share2 size={16} /> Share link</button>}
        {user && list?.id && <button type="button" className="btn-primary" onClick={() => setShowPicker(true)}><Plus size={16} /> {setId ? 'Additional Variants' : 'Add Cards'}</button>}
      </div>
    </header>
    {!deckId && (
      <div className="flex flex-wrap gap-2 border-b border-border pb-3" role="tablist" aria-label="View mode">
        <button
          type="button"
          role="tab"
          aria-selected={viewTab === 'list'}
          onClick={() => setViewTab('list')}
          className={`rounded-full border px-4 py-1.5 text-xs font-bold transition-colors ${viewTab === 'list' ? 'border-brand-red bg-brand-red/20 text-brand-red' : 'border-border text-text-secondary hover:bg-bg-elevated'}`}
        >
          {setId ? 'Collection' : 'Card List'}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewTab === 'planner'}
          onClick={() => setViewTab('planner')}
          className={`rounded-full border px-4 py-1.5 text-xs font-bold transition-colors ${viewTab === 'planner' ? 'border-brand-red bg-brand-red/20 text-brand-red' : 'border-border text-text-secondary hover:bg-bg-elevated'}`}
        >
          Binder Planner
        </button>
      </div>
    )}
    {!deckId && viewTab === 'planner' ? (
      <BinderPlannerView
        sourceKind={setId ? 'collection' : 'binder'}
        sourceId={setId ? (list?.set_id || setId) : String(listId)}
        defaultTitle={`${list?.name || (setId ? 'Collection' : 'Binder')} Binder`}
      />
    ) : <>
    {data?.composition && <div className="flex flex-wrap gap-4 text-xs text-text-secondary">{Object.entries(data.composition).map(([name, count]) => <span key={name}>{name}: {count}</span>)}</div>}
    <div className="flex flex-wrap gap-3">
      <label className="relative min-w-0 flex-1"><Search size={16} className="absolute left-3 top-3 text-text-muted" />
        <input className="input w-full pl-10" placeholder="Name, number, or variant" aria-label="Search checklist" value={search} onChange={event => setFilter('card_q', event.target.value, true)} /></label>
      {!trade && <select className="select w-full sm:w-44" aria-label="Ownership status" value={status} onChange={event => setFilter('status', event.target.value)}>
        {setId && <option value="collection">Collection ({collectionCount})</option>}
        <option value="all">All variants ({allCount})</option><option value="missing">Missing ({missingCount})</option><option value="owned">Owned ({ownedCount})</option>
        {setId && <option value="for_trade">For Trade ({tradeCount})</option>}
        {setId && <option value="hidden">Hidden cards ({hiddenCount})</option>}
      </select>}
      <select className="select w-full sm:w-56" aria-label="Sort checklist cards" value={sort} onChange={event => setFilter('card_sort', event.target.value)}>
        {CARD_SORT_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </div>
    {setId && <div className="grid min-w-0 gap-3 sm:grid-cols-2" aria-label="Collection card ranges">
      <CardRangeFilter label={`Card price (${currency})`} from={minPrice} to={maxPrice} onFromChange={value => setFilter('min_price', value, true)} onToChange={value => setFilter('max_price', value, true)} />
      <CardRangeFilter label="Card number" kind="number" from={minNumber} to={maxNumber} onFromChange={value => setFilter('min_number', value, true)} onToChange={value => setFilter('max_number', value, true)} />
    </div>}
    {user && list && <div role="status" className="flex min-h-8 flex-wrap items-center gap-2 text-xs text-text-secondary">
      {quantitySaves.pending > 0 && <>{quantitySaves.saving && <LoadingIndicator compact label="Saving quantities" />}<span>{quantitySaves.failed ? 'Quantity changes not saved.' : quantitySaves.saving ? 'Saving quantities…' : 'Quantity changes save after 1.5 seconds.'}</span>
        <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => void quantitySaves.flush()}>{quantitySaves.failed ? 'Retry save' : 'Save now'}</button></>}
    </div>}
    {!isLoading && !isError && <div className="space-y-1 text-xs text-text-secondary">
      <p role="status">Showing {filtered.length} of {viewTotal} {viewTotal === 1 ? 'variant' : 'variants'} · {filteredOwned} {trade ? 'total' : 'owned'} {filteredOwned === 1 ? 'copy' : 'copies'}{!trade && <> · {filteredMissing} missing {filteredMissing === 1 ? 'copy' : 'copies'}</>}</p>
      <p className="text-text-muted">{trade ? 'Every copy in this Trade Binder is owned and available for trade.' : setId ? 'One owned copy of each variant counts toward collection progress. For Trade marks variants with more than one owned copy. Hidden cards are excluded from completion.' : 'Partially owned cards appear in both Owned and Missing.'}</p>
    </div>}
    {isError && <p role="alert" className="text-brand-red">Could not load this checklist.</p>}
    {!isLoading && <SelectionToolbar selection={selection} busy={selectionBusy} visible={filtered.map(entry => [`${entry.card.id}:${entry.variant_key}`, entry])}
      startActions={list && <SaveViewButton name={`${list.name} view`.slice(0, 80)} definition={{ operation: 'source', sort, source: { scope: setId ? 'collection' : 'list', set_id: setId || null, list_id: setId ? null : Number(listId), language: 'all', q: search, status, min_price: minPrice || null, max_price: maxPrice || null, min_number: minNumber || null, max_number: maxNumber || null, price_currency: currency, public_only: !user } }} />}>
      {user && <>
        {setId ? <><button className="btn-ghost" disabled={!selection.count || selectionBusy} onClick={() => bulk('hide')}>Hide selected</button><button className="btn-ghost" disabled={!selection.count || selectionBusy} onClick={() => bulk('restore')}>Restore selected</button></>
          : <button className="btn-ghost text-brand-red" disabled={!selection.count || selectionBusy} onClick={() => bulk('remove')}>Remove selected</button>}
        {!trade && <><button className="btn-ghost" disabled={!selection.count || selectionBusy} onClick={() => bulk('owned')}>Mark owned</button>
        <button className="btn-ghost" disabled={!selection.count || selectionBusy} onClick={() => bulk('missing')}>Mark missing</button></>}
      </>}
      <button className="btn-ghost cart-add-button" title="Maximum 200 variants per cart addition" disabled={!selection.count || selection.count > 200 || selectionBusy || selection.items.every(entry => entry.is_custom_variant)} onClick={async () => {
        setSelectionBusy(true)
        try { await cart.addSelection(selection.items.filter(entry => !entry.is_custom_variant).map(entry => ({ card_id: entry.card.id, variant_key: entry.variant_key }))); selection.clear() }
        catch (error) { toast.error(getApiErrorMessage(error)) } finally { setSelectionBusy(false) }
      }}>Add selected to cart</button>
      <button className="btn-ghost" disabled={!selection.count || selectionBusy} onClick={() => setGeneratingProxies(selection.items)}>Selected proxies</button>
      {selectionBusy && <LoadingIndicator compact>Updating selected cards…</LoadingIndicator>}
    </SelectionToolbar>}
    {isLoading ? <LoadingIndicator className="w-full">Loading checklist...</LoadingIndicator> : <div className="grid auto-rows-fr grid-cols-2 items-stretch gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
      {filtered.map(entry => <Entry key={entry.id || `${entry.card.id}:${entry.variant_key}`} entry={entry}
        editable={Boolean(user)} collection={Boolean(setId)} binder={list?.type === 'binder'} trade={trade} busy={removeMutation.isPending || selectionBusy} selection={selection}
        onUpdate={updates => quantitySaves.update(entry.id, updates)}
        onEditImage={() => setEditingImage({ card: entry.card, variantKey: entry.variant_key, variantName: entry.variant, imageUrl: entry.image_url, hasOverride: entry.has_image_override })}
        onPreview={() => previewSequence.open(entry)}
        onDetails={() => detailSequence.open(entry)}
        onRemove={async () => {
          const confirmed = await confirmDialog({ title: 'Remove entry', message: `${entry.card.name} · ${entry.variant}`, confirmLabel: 'Remove', destructive: true })
          if (confirmed && await quantitySaves.flush()) removeMutation.mutate(entry.id)
        }} />)}
    </div>}
    {!isLoading && !filtered.length && !isError && <p className="py-10 text-center text-text-muted">No matching card variants.</p>}
    </>}
    {showPicker && <CataloguePicker listId={list.id} setId={setId} tradeBinder={trade}
      initialLanguage={setId ? entries[0]?.card?.lang || searchParams.get('lang') || setId.split('_').pop() : 'en'}
      onClose={() => setShowPicker(false)} />}
    {editingImage && <ImageOverrideEditor {...editingImage} onClose={() => setEditingImage(null)} />}
    {detailEntry && list && (user ? <VariantPicker card={detailEntry.card} listId={list.id} collection={Boolean(setId)} tradeBinder={trade} initialVariantKey={detailEntry.variant_key} navigation={detailSequence.navigation} onClose={detailSequence.close} />
      : <PublicCardDetails card={detailEntry.card} initialVariantKey={detailEntry.variant_key} navigation={detailSequence.navigation} onClose={detailSequence.close} />)}
    {generatingProxies && list && <ProxyGenerator key={setId || listId} name={list.name} entries={Array.isArray(generatingProxies) ? generatingProxies : entries} visibleEntries={Array.isArray(generatingProxies) ? generatingProxies : filtered} initialScope={Array.isArray(generatingProxies) ? 'view' : 'all'} sort={sort} onClose={() => setGeneratingProxies(false)} />}
    {exporting && setId && list && <CollectionExportDialog collection={{ ...list, set_id: setId }} entries={entries} currentEntries={filtered} sort={sort} currency={data.currency || currency} onClose={() => setExporting(false)} />}
    {sharing && shareable && <ShareChecklistLink name={list.name} status={status} kind={setId ? 'collection' : 'binder'}
      url={checklistShareUrl(window.location.href, { status, search })} hidden={!setId && !list.is_public} onClose={() => setSharing(false)} />}
    {previewEntry && <ImageZoomOverlay navigation={previewSequence.navigation} src={resolveChecklistImageUrl(previewEntry, 'large')}
      alt={`${previewEntry.card.name} ${previewEntry.variant}`} onClose={previewSequence.close}
      caption={<PriceValue amount={previewEntry.price} quote={previewEntry.price_quote} currency={previewEntry.currency} />} />}
  </div>
}

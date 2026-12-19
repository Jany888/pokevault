import { useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Award, Eye, EyeOff, Pencil, Plus, Search, Share2, Trash2, ZoomIn } from 'lucide-react'
import toast from 'react-hot-toast'
import { addGradedCard, deleteGradedCard, getApiErrorMessage, getChecklist, getChecklistCard, getCartCard, getPriceChartingGuide, updateChecklistList, updateGradedCard } from '../../api/client'
import { useAuth } from '../../contexts/AuthContext'
import { useSettings } from '../../contexts/SettingsContext'
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext'
import { invalidateChecklistState } from '../../utils/queryInvalidation'
import { resolveChecklistImageUrl } from '../../utils/imageUrl'
import { sortChecklistEntries } from '../../utils/checklistSorting'
import { useDetailSequence } from '../../hooks/useDetailSequence'
import { useDetailSwipe } from '../../hooks/useDetailSwipe'
import DetailNavigation from '../card-system/DetailNavigation'
import ChecklistNav from './ChecklistNav'
import SaveViewButton from './SaveViewButton'
import { ListCoverAction, ListCoverImage } from './ListCover'
import CataloguePicker from './CataloguePicker'
import Modal from '../ui/Modal'
import QuantityInput from '../ui/QuantityInput'
import PriceValue from '../PriceValue'
import ImageZoomOverlay from '../ImageZoomOverlay'
import CardInformation from '../CardInformation'
import CardSummary from '../card-system/CardSummary'
import ShareChecklistLink from './ShareChecklistLink'
import CartAddButton from '../cart/CartAddButton'
import { bulkRemoveGradedCards } from '../../api/client'
import { useCardSelection } from '../../hooks/useCardSelection'
import { useShoppingCart } from '../../contexts/ShoppingCartContext'
import SelectionToolbar from '../card-system/SelectionToolbar'
import SelectionButton from '../ui/SelectionButton'
import LoadingImage from '../ui/LoadingImage'
import LoadingIndicator from '../ui/LoadingIndicator'
import PageContainer from '../ui/PageContainer'
import SlabPhotos from './SlabPhotos'
import { parseCartBuyPrice } from '../../utils/shoppingCart'

const COMPANIES = ['PSA', 'CGC', 'ACE', 'BGS', 'SGC', 'TAG']
const GRADES = Array.from({ length: 19 }, (_, index) => String(1 + index * 0.5))

function guideCondition(company, grade, special) {
  if (special === 'pristine') return 'CGC 10 Pristine'
  if (special === 'black') return 'BGS 10 Black'
  if (Number(grade) === 10) return `${company} 10`
  return `Grade ${{ '7.5': '7', '8.5': '8' }[grade] || grade}`
}

function GradedCardEditor({ listId, card, existing, onClose, onSaved }) {
  const { currency } = useSettings()
  const [variant, setVariant] = useState(existing?.variant_key || card.variants?.[0]?.key || '')
  const [company, setCompany] = useState(existing?.company || 'PSA')
  const [grade, setGrade] = useState(String(Number(existing?.grade || 10)))
  const [special, setSpecial] = useState(existing?.special || 'standard')
  const [quantity, setQuantity] = useState(existing?.quantity || 1)
  const [certificate, setCertificate] = useState(existing?.certificate || '')
  const [notes, setNotes] = useState(existing?.notes || '')
  const [cost, setCost] = useState(existing?.purchase_cost ?? '')
  const [costCurrency, setCostCurrency] = useState(existing?.purchase_currency || currency)
  const parsedCost = parseCartBuyPrice(cost)
  const [manualPrice, setManualPrice] = useState(existing?.manual_price ?? '')
  const [manualCurrency, setManualCurrency] = useState(existing?.manual_currency || currency)
  const parsedPrice = parseCartBuyPrice(manualPrice)
  const { data, isLoading: priceLoading, isError: priceError } = useQuery({ queryKey: ['pricecharting', card.id, variant, currency], queryFn: () => getPriceChartingGuide(card.id, { variant_key: variant || undefined }), enabled: Boolean(variant), refetchInterval: 15000 })
  const variants = card.variants || (existing ? [{ key: existing.variant_key, name: existing.variant }] : [])
  const prices = Array.isArray(data?.prices) ? data.prices : []
  const condition = guideCondition(company, grade, special)
  const sameIdentity = existing && variant === existing.variant_key && company === existing.company && Number(grade) === Number(existing.grade) && special === (existing.special || 'standard')
  const quote = prices.find(item => item.value === condition)?.quote ?? (!data && sameIdentity ? existing.fetched_price_quote : null)
  const raw = prices.find(item => item.value === 'Ungraded')?.quote
  const save = useMutation({ mutationFn: () => {
    const body = { card_id: card.id, variant_key: variant, company, grade, special, quantity, certificate: certificate.trim(), notes, purchase_cost: parsedCost ?? null, purchase_currency: costCurrency, manual_price: parsedPrice ?? null, manual_currency: manualCurrency }
    return existing ? updateGradedCard(listId, existing.id, body) : addGradedCard(listId, body)
  }, onSuccess: onSaved, onError: error => toast.error(getApiErrorMessage(error)) })
  return <Modal isOpen onClose={save.isPending ? undefined : onClose} title={existing ? 'Edit graded card' : 'Add graded card'} size="md">
    <form className="space-y-4 p-4 sm:p-5" onSubmit={event => { event.preventDefault(); if (parsedCost !== undefined && parsedPrice !== undefined) save.mutate() }}>
      <p className="break-words text-sm font-bold">{card.name} · #{card.number} · {card.lang?.toUpperCase()}</p>
      <label className="block text-xs text-text-secondary">Card variant<select className="select mt-1 w-full" value={variant} onChange={event => { setVariant(event.target.value); setManualPrice('') }}>
        {variants.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
      </select></label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-xs text-text-secondary">Grading company<select className="select mt-1 w-full" value={company} onChange={event => { setCompany(event.target.value); setSpecial('standard'); setManualPrice('') }}>{COMPANIES.map(item => <option key={item}>{item}</option>)}</select></label>
        <label className="block text-xs text-text-secondary">Grade<select className="select mt-1 w-full" value={grade} onChange={event => { setGrade(event.target.value); setSpecial('standard'); setManualPrice('') }}>{GRADES.map(item => <option key={item}>{item}</option>)}</select></label>
      </div>
      {Number(grade) === 10 && ['CGC', 'BGS'].includes(company) && <label className="block text-xs text-text-secondary">Grade distinction<select className="select mt-1 w-full" value={special} onChange={event => { setSpecial(event.target.value); setManualPrice('') }}><option value="standard">Standard 10</option>{company === 'CGC' ? <option value="pristine">Pristine 10</option> : <option value="black">Black Label 10</option>}</select></label>}
      <section aria-label="Graded card pricing" className="space-y-3 rounded-xl border border-border bg-bg-elevated/30 p-3">
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <div className="min-w-0" role="group" aria-label="Saved manual price"><p className="mb-1 text-xs text-text-muted">Saved manual price</p>{existing?.price_is_manual ? <PriceValue className="card-price-highlight" quote={existing.price_quote} /> : <p className="text-sm text-text-muted">Not set</p>}</div>
          <div className="min-w-0" role="group" aria-label="Fetched graded price"><p className="mb-1 text-xs text-text-muted">Fetched price · {condition}</p>{priceLoading && !quote ? <LoadingIndicator compact label="Loading fetched price" /> : <PriceValue className="card-price-highlight" quote={quote} />}</div>
        </div>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="block min-w-0 text-xs text-text-secondary">Manual price per graded card<input type="text" inputMode="decimal" maxLength={14} className="input mt-1 w-full" value={manualPrice} disabled={save.isPending} onChange={event => setManualPrice(event.target.value)} aria-invalid={parsedPrice === undefined} placeholder="Use fetched price" /></label>
          <label className="block min-w-0 text-xs text-text-secondary">Price currency<select className="select mt-1 w-full" value={manualCurrency} disabled={save.isPending} onChange={event => setManualCurrency(event.target.value)}>{[...new Set([currency, existing?.manual_currency, 'EUR', 'USD', 'JPY'].filter(Boolean))].map(code => <option key={code}>{code}</option>)}</select></label>
        </div>
        {parsedPrice === undefined && <p role="alert" className="text-xs text-brand-red">Enter a nonnegative price with up to four decimal places.</p>}
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="min-w-0 flex-1 text-xs text-text-muted">{parsedPrice === null ? 'The fetched price will be used when you save.' : 'Your manual price will be used when you save.'}</p><button type="button" className="btn-ghost min-h-11 text-xs" disabled={manualPrice === '' || save.isPending} onClick={() => setManualPrice('')}>Use fetched price</button></div>
        {priceError && <p role="status" className="text-xs text-yellow">Could not load the price guide.{quote ? ' Showing the last saved fetched price.' : ' You can still set a manual price.'}</p>}
        <p className="text-xs text-text-muted">RAW (ungraded): <PriceValue quote={raw} /></p>
      </section>
      {data?.fetch_error && <p role="status" className="break-words text-xs text-yellow">Price refresh failed: {data.fetch_error}. {quote ? 'Showing the last saved price.' : 'Open card details to retry or link its exact PriceCharting product.'}</p>}
      <label className="block text-xs text-text-secondary">Certificate number (optional)<input className="input mt-1 w-full" value={certificate} maxLength={255} onChange={event => { setCertificate(event.target.value); if (event.target.value.trim()) setQuantity(1) }} /></label>
      <div><p className="mb-1 text-xs text-text-secondary">Owned slabs</p><QuantityInput min={1} max={certificate.trim() ? 1 : 99} value={quantity} label="Number of graded cards" onChange={setQuantity} disabled={save.isPending} /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-text-secondary">Purchase cost per slab (private)<input className="input mt-1 w-full" inputMode="decimal" value={cost} maxLength={14} aria-invalid={parsedCost === undefined} placeholder="Not recorded" onChange={event => setCost(event.target.value)} /></label>
        <label className="block text-xs text-text-secondary">Purchase currency<select className="select mt-1 w-full" value={costCurrency} onChange={event => setCostCurrency(event.target.value)}>{[...new Set([currency, existing?.purchase_currency, 'EUR', 'USD', 'JPY'].filter(Boolean))].map(code => <option key={code}>{code}</option>)}</select></label>
      </div>
      {parsedCost === undefined && <p role="alert" className="text-xs text-brand-red">Enter a nonnegative cost with up to four decimal places.</p>}
      <p className="text-xs text-text-muted">Purchase cost is admin-only and does not change estimated value. Add front/back photos from the saved card's details.</p>
      <label className="block text-xs text-text-secondary">Notes (optional)<textarea className="input mt-1 w-full" value={notes} maxLength={2000} onChange={event => setNotes(event.target.value)} /></label>
      <p className="text-xs text-text-muted">General grade values combine grading companies. Unavailable company prices stay unknown. Each saved entry represents cards you own.</p>
      <button type="submit" className="btn-primary w-full" disabled={!variant || parsedCost === undefined || parsedPrice === undefined || save.isPending}><Award size={16} /> {save.isPending ? 'Saving…' : 'Save graded card'}</button>
    </form>
  </Modal>
}

function Details({ entry, listId, onClose, navigation, editable }) {
  const { card } = entry
  const [zoom, setZoom] = useState(false)
  const [photoZoom, setPhotoZoom] = useState(null)
  const swipe = useDetailSwipe(navigation, !zoom && !photoZoom)
  const { data } = useQuery({ queryKey: ['graded-card-details', editable, card.id], queryFn: () => editable ? getChecklistCard(card.id) : getCartCard(card.id) })
  return <>
    <Modal isOpen onClose={onClose} title={`${card.name} details`} size="lg" isObscured={Boolean(zoom || photoZoom)}><div {...swipe} className="space-y-4 p-4 sm:p-5">
      <DetailNavigation navigation={navigation} />
      <button type="button" data-card-swipe-surface className="mx-auto block cursor-zoom-in" aria-label={`Enlarge ${card.name} image`} onClick={() => setZoom(true)}><LoadingImage src={resolveChecklistImageUrl(entry)} alt={card.name} className="h-48 max-w-full rounded object-contain" /></button>
      <CardSummary card={card} variants={[entry.variant]} price={<PriceValue quote={entry.price_quote} className="card-price-highlight" />} detail={`${entry.company} ${Number(entry.grade)}`} />
      {entry.certificate && <p className="text-xs text-text-secondary">Certificate {entry.certificate}</p>}
      {editable && entry.purchase_cost != null && <div className="rounded-xl border border-yellow/30 p-3"><p className="mb-1 text-xs text-text-muted">Purchase cost per slab (private)</p><PriceValue quote={entry.purchase_cost_quote} className="font-semibold text-yellow" /></div>}
      <SlabPhotos listId={listId} entry={entry} editable={editable} onPreview={setPhotoZoom} />
      <CardInformation card={data || card} showGradedPrices={editable} gradedVariant={entry.variant_key} gradedCondition={guideCondition(entry.company, String(Number(entry.grade)), entry.special)} />
    </div></Modal>
    {photoZoom && <ImageZoomOverlay {...photoZoom} onClose={() => setPhotoZoom(null)} />}
    {zoom && <ImageZoomOverlay src={resolveChecklistImageUrl(entry, 'large')} alt={card.name} navigation={navigation} onClose={() => setZoom(false)} caption={<PriceValue quote={entry.price_quote} />} />}
  </>
}

export default function GradedCollectionPage() {
  const { listId } = useParams()
  const { user } = useAuth()
  const editable = user?.role === 'admin'
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const confirm = useConfirmDialog()
  const selection = useCardSelection(`graded:${listId}`)
  const cart = useShoppingCart()
  const [selectionBusy, setSelectionBusy] = useState(false)
  const { currency, settings } = useSettings()
  const [picker, setPicker] = useState(false)
  const [editing, setEditing] = useState(null)
  const [sharing, setSharing] = useState(false)
  const search = searchParams.get('card_q') || ''
  const sort = ['release_desc', 'release_asc', 'name_asc', 'price_desc', 'price_asc'].includes(searchParams.get('card_sort')) ? searchParams.get('card_sort') : 'release_desc'
  const setFilter = (key, value) => setSearchParams(previous => {
    const next = new URLSearchParams(previous)
    if (value) next.set(key, value)
    else next.delete(key)
    return next
  }, { replace: true })
  const { data, isLoading, isError } = useQuery({ queryKey: ['checklists', 'graded', listId, Boolean(user), currency, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: () => getChecklist(listId), refetchInterval: 15000 })
  const refresh = async () => { await invalidateChecklistState(queryClient); setEditing(null) }
  const remove = useMutation({ mutationFn: entryId => deleteGradedCard(listId, entryId), onSuccess: refresh, onError: error => toast.error(getApiErrorMessage(error)) })
  const list = data?.list
  const visibility = useMutation({ mutationFn: () => updateChecklistList(listId, { is_public: !list.is_public }), onSuccess: () => invalidateChecklistState(queryClient), onError: error => toast.error(getApiErrorMessage(error)) })
  const rows = Array.isArray(data?.entries) ? data.entries : []
  const matching = rows.filter(item => `${item.card.name} ${item.card.number} ${item.variant} ${item.company} ${item.grade} ${item.certificate}`.toLowerCase().includes(search.toLowerCase()))
  const filtered = sort.startsWith('price_') ? [...matching].sort((a, b) => a.price == null ? b.price == null ? 0 : 1 : b.price == null ? -1 : (sort === 'price_asc' ? 1 : -1) * (a.price - b.price)) : sortChecklistEntries(matching, sort)
  const detailSequence = useDetailSequence(filtered, undefined, `${listId}:${editable}`)
  const details = detailSequence.selected
  const previewSequence = useDetailSequence(filtered, undefined, `${listId}:${editable}`)
  const preview = previewSequence.selected
  const removeSelected = async () => {
    if (!await confirm({ title: 'Remove selected graded cards?', message: `Remove ${selection.count} entries from this graded collection?`, confirmLabel: 'Remove', destructive: true })) return
    setSelectionBusy(true)
    try { await bulkRemoveGradedCards(listId, selection.items.map(item => item.id)); selection.clear(); await refresh() }
    catch (error) { toast.error(getApiErrorMessage(error)) }
    finally { setSelectionBusy(false) }
  }
  if (isLoading) return <LoadingIndicator label="Loading Graded Collection" />
  if (isError || list?.type !== 'graded') return <p role="alert" className="p-6 text-brand-red">Graded Collection not found.</p>
  return <PageContainer size="wide" className="pb-16">
    <ChecklistNav />
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
      <div className="min-w-0"><button className="btn-ghost mb-2 px-0 text-xs" onClick={() => navigate('/graded')}><ArrowLeft size={14} /> Graded Collection</button><div className="flex items-center gap-4">{list.image_url && <ListCoverImage list={list} className="h-16 w-16 sm:h-20 sm:w-20" />}<h1 className="min-w-0 break-words text-2xl font-bold">{list.name}</h1></div>{list.description && <p className="mt-1 text-xs text-text-muted">{list.description}</p>}</div>
      <div className="flex flex-wrap items-center gap-2">
        {editable && <button type="button" className={`btn-ghost ${list.is_public ? 'text-green' : 'text-red-500'}`} aria-label={`${list.is_public ? 'Hide' : 'Publish'} ${list.name} ${list.is_public ? 'from' : 'for'} guests`} aria-pressed={Boolean(list.is_public)} disabled={visibility.isPending} onClick={() => visibility.mutate()}>{list.is_public ? <Eye size={16} className="text-green" /> : <EyeOff size={16} className="text-red-500" />}{list.is_public ? 'Published' : 'Publish'}</button>}
        <button type="button" className="btn-ghost" onClick={() => setSharing(true)}><Share2 size={16} /> Share link</button>
        {editable && <><ListCoverAction list={list} /><button className="btn-primary" onClick={() => setPicker(true)}><Plus size={16} /> Add graded card</button></>}
      </div>
    </header>
    <div className="grid gap-3 sm:grid-cols-2"><div className="rounded-xl border border-border p-4"><p className="text-xs text-text-muted">Owned graded cards</p><p className="mt-1 text-2xl font-bold">{list.owned_quantity}</p></div>
      <div className="rounded-xl border border-border p-4"><p className="mb-1 text-xs text-text-muted">Graded collection value</p><PriceValue quote={list.owned_value_quote} amount={list.owned_value} className="card-price-highlight" />{list.unpriced_owned_quantity > 0 && <p className="mt-2 text-xs text-yellow">{list.unpriced_owned_quantity} cards have no verified price yet.</p>}</div></div>
    <div className="flex flex-wrap gap-3"><label className="relative min-w-0 flex-1"><Search size={15} className="absolute left-3 top-3 text-text-muted" /><input className="input w-full pl-9" placeholder="Search cards, grades, certificates…" aria-label="Search graded cards" value={search} onChange={event => setFilter('card_q', event.target.value)} /></label>
      <select className="select w-full sm:w-52" aria-label="Sort graded cards" value={sort} onChange={event => setFilter('card_sort', event.target.value)}><option value="release_desc">Newest release first</option><option value="release_asc">Oldest release first</option><option value="name_asc">Name A–Z</option><option value="price_desc">Highest value first</option><option value="price_asc">Lowest value first</option></select></div>
    <SelectionToolbar selection={selection} visible={filtered.map(item => [item.id, item])} busy={selectionBusy || cart.busy}
      startActions={<SaveViewButton name={`${list.name} view`.slice(0, 80)} definition={{ operation: 'source', sort, source: { scope: 'list', list_id: Number(listId), language: 'all', q: search, status: 'all', price_currency: currency, public_only: !editable } }} />}>
      {editable && <button type="button" className="btn-ghost text-brand-red" disabled={!selection.count || selectionBusy} onClick={removeSelected}>Remove selected</button>}
      <button type="button" className="btn-ghost cart-add-button" disabled={!selection.count || selection.count > 200 || cart.busy} onClick={() => cart.addSelection(selection.items.map(item => ({ card_id: item.card.id, variant_key: item.variant_key, kind: 'graded', company: item.company, grade: String(item.grade), special: item.special || 'standard' }))).then(selection.clear).catch(error => toast.error(getApiErrorMessage(error)))}>Add selected to cart</button>
      {selectionBusy && <LoadingIndicator compact label="Saving selection" />}
    </SelectionToolbar>
    <div data-testid="graded-card-grid" className="grid auto-rows-fr grid-cols-2 items-stretch gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">{filtered.map(item => {
      const gradeLabel = `${item.company} ${Number(item.grade)}${item.special && item.special !== 'standard' ? ` ${item.special}` : ''}`
      return <article key={item.id} {...selection.bind(item.id, item)} style={{ WebkitTouchCallout: 'none' }} className={`checklist-card card-summary-container relative flex h-full min-w-0 flex-col rounded-lg border p-2 ${selection.has(item.id) ? 'outline outline-2 outline-brand-red' : ''}`} data-ownership="owned">
        {selection.active && <div className="absolute left-2 top-2 z-10"><SelectionButton compact label={`Select ${item.card.name} ${item.company} ${item.grade}`} selected={selection.has(item.id)} onClick={() => selection.toggle(item.id, item)} /></div>}
        <button type="button" className="group relative block w-full cursor-zoom-in rounded-md focus-visible:ring-2 focus-visible:ring-brand-red" aria-label={`Enlarge ${item.card.name} ${item.company} ${item.grade}`} onClick={() => previewSequence.open(item)}>
          <LoadingImage className="card-grid-image" src={resolveChecklistImageUrl(item)} alt={`${item.card.name} ${item.variant}`} loading="lazy" /><span aria-hidden="true" className="absolute bottom-1 right-1 rounded-full border border-border bg-bg/90 p-1 text-text-secondary"><ZoomIn size={14} /></span>
        </button>
        <CardSummary className="my-3" card={item.card} variants={[item.variant]} onNameClick={() => detailSequence.open(item)}
          price={<PriceValue className="card-price-highlight" quote={item.price_quote} />} accessory={<>{item.price_is_manual && <span className="badge-yellow text-[10px]" title="Manual value for this graded collection entry">Manual price</span>}<span title={gradeLabel} className="max-w-full truncate rounded-md border border-yellow/40 bg-yellow/10 px-1.5 py-1 text-[10px] font-bold text-yellow">{gradeLabel}</span><span className="max-w-full text-[10px] text-text-muted">RAW: <PriceValue quote={item.raw_price_quote} /></span></>} />
        <p className="mt-2 text-xs font-semibold text-green">{item.quantity} owned</p>
        {editable && item.purchase_cost != null && <p className="mt-1 text-[11px] text-yellow">Cost / slab: <PriceValue quote={item.purchase_cost_quote} unpriced={`${item.purchase_cost} ${item.purchase_currency}`} /></p>}
        {item.certificate && <p className="mt-1 truncate text-[11px] text-text-secondary" title={`Certificate ${item.certificate}`}>Certificate {item.certificate}</p>}
        {editable && item.notes && <p className="mt-1 line-clamp-2 text-[11px] text-text-muted" title={item.notes}>{item.notes}</p>}
        <div className="mt-2 grid gap-2 border-t border-border pt-2">
          <div className="card-utility-actions"><CartAddButton card={item.card} variantKey={item.variant_key} condition={{ kind: 'graded', company: item.company, grade: item.grade, special: item.special || 'standard' }} />
          </div>
          <div className="card-utility-actions">
            {(editable || Object.keys(item.slab_photos || {}).length > 0) && <button type="button" className="btn-ghost min-h-11 min-w-0 flex-1 px-1 text-xs" aria-label={`View ${item.card.name} slab record`} onClick={() => detailSequence.open(item)}>Slab record</button>}
            {editable && <><button type="button" className="btn-ghost card-icon-button" title="Edit graded card and price" aria-label={`Edit ${item.card.name} graded card`} onClick={() => setEditing({ card: item.card, existing: item })}><Pencil size={16} /></button>
              <button type="button" className="btn-ghost card-icon-button text-red-500" title="Remove graded card" disabled={remove.isPending} aria-label={`Remove ${item.card.name} graded card`} onClick={async () => { if (await confirm({ title: 'Remove graded card', message: `${item.card.name} · ${item.company} ${item.grade}`, confirmLabel: 'Remove', destructive: true })) remove.mutate(item.id) }}><Trash2 size={16} /></button></>}
          </div>
        </div>
      </article>
    })}</div>
    {!filtered.length && <p className="py-8 text-center text-text-muted">{rows.length ? 'No graded cards match your search.' : 'Add your first graded card.'}</p>}
    {editable && picker && <CataloguePicker selectionOnly onClose={() => setPicker(false)} onSelect={card => { setPicker(false); setEditing({ card }) }} />}
    {editable && editing && <GradedCardEditor key={editing.existing?.id || editing.card.id} listId={listId} {...editing} onClose={() => setEditing(null)} onSaved={refresh} />}
    {details && <Details entry={details} listId={listId} editable={editable} navigation={detailSequence.navigation} onClose={detailSequence.close} />}
    {preview && <ImageZoomOverlay src={resolveChecklistImageUrl(preview, 'large')} alt={preview.card.name} onClose={previewSequence.close} navigation={previewSequence.navigation} caption={<PriceValue quote={preview.price_quote} />} />}
    {sharing && <ShareChecklistLink kind="graded" name={list.name} hidden={!list.is_public} onClose={() => setSharing(false)} url={(() => {
      const url = new URL(`/graded/${list.id}`, window.location.origin)
      if (search.trim()) url.searchParams.set('card_q', search.trim())
      url.searchParams.set('card_sort', sort)
      return url.toString()
    })()} />}
  </PageContainer>
}

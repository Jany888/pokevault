import { useCardSelection } from '../../hooks/useCardSelection'
import SelectionToolbar from '../card-system/SelectionToolbar'
import SelectionButton from '../ui/SelectionButton'
import ProxyGenerator from './ProxyGenerator'
import LoadingImage from '../ui/LoadingImage'
import LoadingIndicator from '../ui/LoadingIndicator'
import { useDeferredValue, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Award, BookOpen, Eye, EyeOff, Layers3, Pencil, Plus, Save, Search, Tags, Trash2, X } from 'lucide-react'
import toast from 'react-hot-toast'
import { createChecklistList, createChecklistVariant, deleteChecklistList, deleteChecklistVariant, getApiErrorMessage, getChecklistCustomVariants, getChecklistLists, updateChecklistList, updateChecklistVariant } from '../../api/client'
import { useSettings } from '../../contexts/SettingsContext'
import { useAuth } from '../../contexts/AuthContext'
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext'
import { resolveCardImageUrl } from '../../utils/imageUrl'
import { invalidateChecklistState } from '../../utils/queryInvalidation'
import Modal from '../ui/Modal'
import CataloguePicker from './CataloguePicker'
import ChecklistNav from './ChecklistNav'
import PriceValue from '../PriceValue'
import CollectionProgress from './CollectionProgress'
import { ListCoverAction, ListCoverImage } from './ListCover'
import { LIST_SORT_OPTIONS, normalizeListSort, sortChecklistLists } from '../../utils/checklistSorting'
import Checkbox from '../ui/Checkbox'
import TradeBinderBadge from './TradeBinderBadge'

function Lists({ kind }) {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const sort = normalizeListSort(searchParams.get('sort'), kind === 'binder' ? 'name_asc' : 'created_desc')
  const search = searchParams.get('q') || ''
  const deferredSearch = useDeferredValue(search.trim())
  const queryClient = useQueryClient()
  const confirmDialog = useConfirmDialog()
  const { pricePrimaryField, currency, settings } = useSettings()
  const { user } = useAuth()
  const editable = user?.role === 'admin'
  const [form, setForm] = useState(null)
  const isDeck = kind === 'deck'
  const isGraded = kind === 'graded'
  const title = isGraded ? 'Graded Collection' : isDeck ? 'Decks' : 'Binders'
  const singular = isGraded ? 'Graded Collection' : isDeck ? 'Deck' : 'Binder'
  const route = isGraded ? 'graded' : isDeck ? 'decks' : 'binders'
  const listQueryKey = ['checklists', 'lists', user?.id || 'guest', deferredSearch, pricePrimaryField, currency, settings.fx_rate_type, settings.cross_language_price_fallback]
  const { data = [], isLoading, isError } = useQuery({
    queryKey: listQueryKey,
    queryFn: () => getChecklistLists({ price_field: pricePrimaryField, q: deferredSearch || undefined }),
    refetchInterval: editable ? false : 30000,
  })
  const saveMutation = useMutation({
    mutationFn: () => {
      const { name, description, target_size, format } = form
      return form.id
        ? updateChecklistList(form.id, { name, description, ...(isDeck ? { target_size, format } : {}), ...(kind === 'binder' ? { is_trade_binder: Boolean(form.is_trade_binder) } : {}) })
        : createChecklistList({ ...form, type: kind })
    },
    onSuccess: async saved => {
      if (!deferredSearch) queryClient.setQueryData(listQueryKey, previous => Array.isArray(previous)
        ? [...previous.filter(item => item.id !== saved.id), saved] : previous)
      setForm(null)
      await invalidateChecklistState(queryClient)
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const removeMutation = useMutation({
    mutationFn: deleteChecklistList,
    onSuccess: async () => { await invalidateChecklistState(queryClient) },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const visibilityMutation = useMutation({
    mutationFn: item => updateChecklistList(item.id, { is_public: !item.is_public }),
    onSuccess: async () => { await invalidateChecklistState(queryClient) },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const lists = isError ? [] : sortChecklistLists(data.filter(item => item.type === kind), sort)
  const hasCovers = lists.some(item => item.image_url)
  const Icon = isGraded ? Award : isDeck ? Layers3 : BookOpen
  const actions = item => <>
    {!isDeck && <button type="button" className={`btn-ghost p-2 ${item.is_public ? 'text-green' : 'text-red-500'}`} title={item.is_public ? 'Hide from guests' : 'Show to guests'}
      aria-label={`${item.is_public ? 'Hide' : 'Show'} ${item.name} ${item.is_public ? 'from' : 'to'} guests`} aria-pressed={Boolean(item.is_public)} disabled={visibilityMutation.isPending} onClick={() => visibilityMutation.mutate(item)}>
      {item.is_public ? <Eye size={16} className="text-green" /> : <EyeOff size={16} className="text-red-500" />}<span className="sr-only">{item.is_public ? 'Visible to guests' : 'Hidden from guests'}</span>
    </button>}
    <ListCoverAction list={item} compact />
    <button type="button" className="btn-ghost p-2" title="Edit list" aria-label={`Edit ${item.name}`} onClick={() => setForm(item)}><Pencil size={16} /></button>
    <button type="button" className="btn-ghost p-2 text-brand-red" title="Delete list" aria-label={`Delete ${item.name}`} disabled={removeMutation.isPending}
      onClick={async () => { if (await confirmDialog({ title: 'Delete list', message: item.name, confirmLabel: 'Delete', destructive: true })) removeMutation.mutate(item.id) }}><Trash2 size={16} /></button>
  </>
  return <div className="space-y-5 pb-20">
    <ChecklistNav />
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
      <h1 className="text-2xl font-bold">{title}</h1>
      {editable && <button type="button" className="btn-primary" onClick={() => setForm({ name: '', description: '', target_size: 60, format: 'Casual', color: '#e3000b' })}>
        <Plus size={16} /> New {singular}
      </button>}
    </header>
    {isGraded ? <p className="text-xs text-text-muted">{editable ? 'Your slabs, grading details, and PriceCharting values. Graded collections are private by default; use the eye button to publish one for guests. Card notes stay private.' : 'Browse graded collections published by the administrator. Viewing only.'}</p> : !isDeck && <p className="text-xs text-text-muted">{editable ? 'Binders are hidden from guests by default. Use the eye button to let visitors view a Binder without logging in.' : 'Browse Binders shared by the administrator. Viewing only.'}</p>}
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-0 flex-1 sm:min-w-64">
        <label htmlFor="list-search" className="mb-1 block text-xs text-text-secondary">Search {title.toLowerCase()}</label>
        <div className="relative"><Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-3 text-text-muted" />
          <input id="list-search" type="search" className="search-with-clear input w-full pl-9 pr-9" value={search} maxLength={255} placeholder="Name, description, card, or set…" aria-describedby="list-search-help"
            onChange={event => setSearchParams(previous => { const next = new URLSearchParams(previous); if (event.target.value) next.set('q', event.target.value); else next.delete('q'); return next }, { replace: true })} />
          {search && <button type="button" className="absolute right-2 top-2 grid size-7 place-items-center rounded text-text-muted hover:text-brand-red" aria-label="Clear list search" onClick={() => setSearchParams(previous => { const next = new URLSearchParams(previous); next.delete('q'); return next }, { replace: true })}><X size={14} /></button>}
        </div>
      </div>
    <label className="flex w-full flex-wrap items-center gap-2 text-xs text-text-muted sm:w-auto">Sort by
      <select className="select w-full sm:w-48" aria-label={`Sort ${title}`} value={sort}
        onChange={event => setSearchParams(previous => {
          const next = new URLSearchParams(previous)
          next.set('sort', event.target.value)
          return next
        })}>
        {LIST_SORT_OPTIONS.filter(([value]) => !isGraded || !value.startsWith('progress_')).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
    </div>
    <p id="list-search-help" className="text-xs text-text-muted">Search list names and descriptions, or find lists containing a card, set, number, or language{!isGraded && ', including specific variants'}. Multiple words can narrow the match.</p>
    {isError && <p role="alert" className="text-brand-red">Could not load lists.</p>}
    {isLoading ? <LoadingIndicator /> : <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {lists.map(item => <article key={item.id} className="saved-list-tile min-w-0 rounded-xl border border-border bg-bg-card/30 p-3">
        {kind === 'binder' && <div className="mb-1.5 flex min-w-0 items-center justify-between gap-2">
          <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => navigate(`/${route}/${item.id}`)}>
            <h2 className="min-w-0 truncate text-sm font-bold" title={item.name}>{item.name}</h2>
            {item.is_trade_binder && <TradeBinderBadge className="shrink-0" />}
          </button>
          {editable && <div aria-label={`${item.name} binder actions`} className="binder-tile-actions flex shrink-0 items-center gap-0.5">{actions(item)}</div>}
        </div>}
        <button type="button" className="block w-full text-left" onClick={() => navigate(`/${route}/${item.id}`)}>
          <div className="flex min-w-0 items-center gap-3">
            {hasCovers ? <ListCoverImage list={item} className={kind === 'binder' ? 'saved-list-cover size-12' : 'saved-list-cover size-16 sm:size-20'}><Icon size={24} style={{ color: item.color }} /></ListCoverImage> : <Icon size={24} className="shrink-0" style={{ color: item.color }} />}
            <div className="min-w-0 flex-1">{kind !== 'binder' && <h2 className="truncate text-sm font-bold" title={item.name}>{item.name}</h2>}
              {item.description && <p className="mt-1 line-clamp-1 text-[11px] text-text-muted" title={item.description}>{item.description}</p>}
              <p className="mt-1 text-xs text-text-secondary">{isGraded ? `${item.owned_quantity} graded cards` : item.is_trade_binder ? `${item.owned_quantity} ${item.owned_quantity === 1 ? 'card' : 'cards'} · ${item.entry_count} ${item.entry_count === 1 ? 'variant' : 'variants'}` : `${item.owned_quantity}/${item.required_quantity} owned · ${item.entry_count} variants`}</p>
              <p className="mt-1"><PriceValue className="card-price-highlight" amount={item.owned_value} quote={item.owned_value_quote} currency={item.currency} /></p>
              {item.is_trade_binder && item.unpriced_owned_quantity > 0 && <p className="mt-1 text-[10px] text-yellow">{item.unpriced_owned_quantity} copies unpriced</p>}
            </div>
          </div>
          {isDeck && <p className="mt-1 text-xs text-text-muted">{item.format} · {item.required_quantity}/{item.target_size} cards</p>}
        </button>
        {!isGraded && !item.is_trade_binder && <CollectionProgress name={item.name} ownedQuantity={item.owned_quantity} requiredQuantity={item.required_quantity} className="mt-2" />}
        {editable && kind !== 'binder' && <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5 border-t border-border pt-2">{actions(item)}</div>}
      </article>)}
    </div>}
    {!isLoading && !isError && !lists.length && <p className="py-10 text-center text-text-muted">{deferredSearch ? `No ${title.toLowerCase()} match your search.` : editable ? `No ${title} yet.` : isGraded ? 'No graded collections have been published yet.' : 'No Binders have been shared yet.'}</p>}
    <Modal isOpen={Boolean(form)} onClose={() => setForm(null)} title={`${form?.id ? 'Edit' : 'New'} ${singular}`} size="md">
      {form && <form className="space-y-4 p-4 sm:p-5" onSubmit={event => { event.preventDefault(); saveMutation.mutate() }}>
        {form.id && <ListCoverAction list={data.find(item => item.id === form.id) || form} />}
        <label className="block text-xs text-text-muted">Name<input className="input mt-1 w-full" value={form.name} maxLength={255} required onChange={event => setForm({ ...form, name: event.target.value })} /></label>
        <label className="block text-xs text-text-muted">Description<textarea className="input mt-1 w-full" value={form.description || ''} maxLength={2000} onChange={event => setForm({ ...form, description: event.target.value })} /></label>
        {kind === 'binder' && <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 text-sm">
          <Checkbox aria-label="Trade Binder" checked={Boolean(form.is_trade_binder)} onChange={event => setForm({ ...form, is_trade_binder: event.target.checked })} />
          <span><span className="font-semibold">Trade Binder</span><span className="mt-1 block text-xs text-text-muted">Every recorded copy is owned and available for trade. Track copies and estimated value instead of completion.</span></span>
        </label>}
        {!form.id && <label className="flex items-center gap-3 text-xs text-text-muted">Color<input type="color" value={form.color} onChange={event => setForm({ ...form, color: event.target.value })} className="h-9 w-12" /></label>}
        {isDeck && <div className="grid grid-cols-2 gap-3">
          <label className="text-xs text-text-muted">Target size<select className="select mt-1 w-full" value={form.target_size} onChange={event => setForm({ ...form, target_size: Number(event.target.value) })}>{[20, 40, 60].map(size => <option key={size} value={size}>{size}</option>)}</select></label>
          <label className="text-xs text-text-muted">Format<select className="select mt-1 w-full" value={form.format} onChange={event => setForm({ ...form, format: event.target.value })}>{['Casual', 'Standard', 'Expanded', 'Unlimited'].map(format => <option key={format}>{format}</option>)}</select></label>
        </div>}
        <button className="btn-primary w-full" type="submit" disabled={!form.name.trim() || saveMutation.isPending}><Save size={16} /> Save</button>
      </form>}
    </Modal>
  </div>
}

function CustomVariants() {
  const selection = useCardSelection('custom-variants')
  const [proxies, setProxies] = useState(null)
  const queryClient = useQueryClient()
  const confirmDialog = useConfirmDialog()
  const { formatPrice } = useSettings()
  const [showPicker, setShowPicker] = useState(false)
  const [form, setForm] = useState(null)
  const { data = [], isLoading, isError } = useQuery({ queryKey: ['checklists', 'custom-variants'], queryFn: getChecklistCustomVariants })
  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = { name: form.name, price_override: form.price === '' ? null : Number(form.price) }
      return form.id ? updateChecklistVariant(form.id, payload) : createChecklistVariant({ ...payload, card_id: form.card.id })
    },
    onSuccess: async () => { setForm(null); await invalidateChecklistState(queryClient) },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const removeMutation = useMutation({
    mutationFn: deleteChecklistVariant,
    onSuccess: async () => { await invalidateChecklistState(queryClient) },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  return <div className="space-y-5 pb-20">
    <ChecklistNav />
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
      <h1 className="text-2xl font-bold">Custom Entries</h1>
      <button type="button" className="btn-primary" onClick={() => setShowPicker(true)}><Plus size={16} /> New Custom Variant</button>
    </header>
    {isLoading && <LoadingIndicator />}
    {isError && <p role="alert" className="text-brand-red">Could not load custom entries.</p>}
    <SelectionToolbar selection={selection} visible={data.map(item => [item.id, item])}>
      <button type="button" className="btn-ghost" disabled={!selection.count} onClick={() => setProxies(selection.items.map(item => ({ ...item, variant: item.name, variant_key: item.key, required_quantity: 1, owned_quantity: 0, is_custom_variant: true })))}>Selected proxies</button>
    </SelectionToolbar>
    <div className="divide-y divide-border">
      {data.map(item => <div key={item.id} {...selection.bind(item.id, item)} style={{ WebkitTouchCallout: 'none' }} className={`relative flex flex-wrap items-center gap-3 rounded-lg py-4 ${selection.has(item.id) ? 'outline outline-2 outline-brand-red' : ''}`}>
        {selection.active && <SelectionButton compact label={`Select ${item.card.name} ${item.name}`} selected={selection.has(item.id)} onClick={() => selection.toggle(item.id, item)} />}
        <LoadingImage src={item.image_url || resolveCardImageUrl(item.card)} alt={item.card.name} className="aspect-[2.5/3.5] w-12 shrink-0 rounded object-contain" />
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-sm font-bold">{item.card.name} · {item.name}</h2>
          <p className="text-xs text-text-muted">{item.card.set_ref?.name || item.card.set_id} · #{item.card.number} · {item.card.lang?.toUpperCase()}</p>
          <p className="mt-1 text-xs text-text-secondary"><span className="text-yellow">Custom</span> · {item.usage_count} list entries · <PriceValue quote={item.price_quote}>{item.price_quote ? undefined : item.price_override == null ? 'Unpriced' : formatPrice(item.price_override)}</PriceValue></p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn-ghost p-2" title="Edit custom variant" aria-label={`Edit ${item.name}`} onClick={() => setForm({ ...item, price: item.price_override ?? '' })}><Pencil size={16} /></button>
          <button type="button" className="btn-ghost p-2 text-brand-red" title="Delete custom variant" aria-label={`Delete ${item.name}`} disabled={removeMutation.isPending}
            onClick={async () => { if (await confirmDialog({ title: 'Delete custom variant', message: `${item.card.name} · ${item.name}`, confirmLabel: 'Delete', destructive: true })) removeMutation.mutate(item.id) }}><Trash2 size={16} /></button>
        </div>
      </div>)}
    </div>
    {!isLoading && !isError && !data.length && <p className="py-10 text-center text-text-muted">No custom variants.</p>}
    {proxies && <ProxyGenerator name="Custom variants" entries={proxies} visibleEntries={proxies} initialScope="view" onClose={() => setProxies(null)} />}
    {showPicker && <CataloguePicker selectionOnly onClose={() => setShowPicker(false)} onSelect={card => { setShowPicker(false); setForm({ card, name: '', price: '' }) }} />}
    <Modal isOpen={Boolean(form)} onClose={() => setForm(null)} title={form?.id ? 'Edit Custom Variant' : 'New Custom Variant'}>
      {form && <form className="space-y-4 p-4 sm:p-5" onSubmit={event => { event.preventDefault(); saveMutation.mutate() }}>
        <p className="text-sm font-bold">{form.card.name} · #{form.card.number}</p>
        <label className="block text-xs text-text-muted">Variant name<input className="input mt-1 w-full" maxLength={100} value={form.name} required onChange={event => setForm({ ...form, name: event.target.value })} /></label>
        <label className="block text-xs text-text-muted">Unit price (EUR, optional)<input className="input mt-1 w-full" type="number" min="0" step="0.01" value={form.price} onChange={event => setForm({ ...form, price: event.target.value })} /></label>
        <button type="submit" className="btn-primary w-full" disabled={!form.name.trim() || saveMutation.isPending}><Tags size={16} /> Save Custom Variant</button>
      </form>}
    </Modal>
  </div>
}

export default function ChecklistManager({ kind = 'binder' }) {
  return kind === 'custom' ? <CustomVariants /> : <Lists key={kind} kind={kind} />
}

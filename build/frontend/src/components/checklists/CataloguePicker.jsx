import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Camera, Check, Library, Minus, Plus, ScanLine, Search } from 'lucide-react'
import toast from 'react-hot-toast'
import Modal from '../ui/Modal'
import UnifiedCardScanner from '../UnifiedCardScanner'
import { addChecklistCards, getApiErrorMessage, getCartCatalogue, getChecklistCatalogue, getChecklistLists, getOfficialCollectionLanguages, getOfficialCollections } from '../../api/client'
import CartAddButton from '../cart/CartAddButton'
import { resolveCardImageUrl } from '../../utils/imageUrl'
import { invalidateChecklistState } from '../../utils/queryInvalidation'
import { TCGDEX_LANGUAGES, normalizeTcgdexLanguage } from '../../utils/tcgdexLanguages'
import VariantPicker from './VariantPicker'
import PriceValue from '../PriceValue'
import { useSettings } from '../../contexts/SettingsContext'
import CardSummary from '../card-system/CardSummary'
import { useAuth } from '../../contexts/AuthContext'
import PublicCardDetails from './PublicCardDetails'
import ChecklistNav from './ChecklistNav'
import Pagination from '../ui/Pagination'
import { useCataloguePageSize } from '../../hooks/useCataloguePageSize'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { useCardSelection } from '../../hooks/useCardSelection'
import { useShoppingCart } from '../../contexts/ShoppingCartContext'
import SelectionToolbar from '../card-system/SelectionToolbar'
import SelectionButton from '../ui/SelectionButton'
import LoadingImage from '../ui/LoadingImage'
import LoadingIndicator from '../ui/LoadingIndicator'
import SearchableSelect from '../ui/SearchableSelect'
import SaveViewButton from './SaveViewButton'
import { useCatalogueDetailNavigation } from '../../hooks/useCatalogueDetailNavigation'

function CataloguePrice({ card }) {
  const available = card.variants.filter(variant => variant.price != null).sort((left, right) => left.price - right.price)
  const variant = available[0] || card.variants.find(item => item.price_quote) || card.variants[0]
  const hasPrice = variant?.price != null || variant?.price_quote?.amount != null || Boolean(variant?.price_quote?.unavailable_reason)
  if (!hasPrice) {
    return <span data-unpriced="true" className="inline-flex min-h-[24px] items-center px-1 text-[11px] font-medium text-text-muted/80" title="No market price available">—</span>
  }
  const variantPrices = card.variants.length > 1
    ? card.variants.map(item => ({
      key: item.key,
      name: item.name || item.label || item.key,
      amount: item.price_quote ? item.price_quote.amount : item.price,
      currency: item.price_quote?.currency || item.currency,
      isDisplayed: item === variant,
    }))
    : null
  return <span className="card-price-highlight"><PriceValue amount={variant?.price} quote={variant?.price_quote} currency={variant?.currency} variantPrices={variantPrices} /></span>
}

export default function CataloguePicker({ listId = null, setId = null, initialLanguage = 'en', isOpen = true, onClose, embedded = false, selectionOnly = false, onSelect, publicCatalogue = false, tradeBinder }) {
  const { user } = useAuth()
  const editable = user?.role === 'admin'
  const publicMode = publicCatalogue || !editable
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { currency, settings, pricePrimaryField } = useSettings()
  const [search, setSearch] = useState('')
  const deferredSearch = useDebouncedValue(search, 250)
  const [language, setLanguage] = useState(() => normalizeTcgdexLanguage(initialLanguage))
  const [page, setPage] = useState(1)
  const { containerRef, columns, pageSize } = useCataloguePageSize()
  const [sort, setSort] = useState('release_desc')
  const [target, setTarget] = useState('')
  const [sourceSet, setSourceSet] = useState('')
  const selection = useCardSelection(`catalogue:${listId}:${setId}:${language}:${target}:${isOpen}`)
  const cart = useShoppingCart()
  useEffect(() => { setPage(1) }, [pageSize])
  const [scannerOpen, setScannerOpen] = useState(false)
  const [variantCard, setVariantCard] = useState(null)
  const activeListId = listId || (target ? Number(target) : null)
  const activeSetId = setId || sourceSet || null
  const { data: enabledLanguages = [], isPending: languagesPending, isError: languagesError } = useQuery({
    queryKey: ['checklists', 'collection-languages'], queryFn: getOfficialCollectionLanguages, enabled: isOpen && !setId,
  })
  const setLanguageCode = normalizeTcgdexLanguage(initialLanguage)
  const languageOptions = TCGDEX_LANGUAGES.filter(item => setId ? item.code === setLanguageCode : enabledLanguages.includes(item.code))
  const cardLanguage = setId ? setLanguageCode : enabledLanguages.includes(language) ? language : (languageOptions[0]?.code || 'en')
  const languagesReady = Boolean(setId) || languageOptions.length > 0
  const { data: sets = [] } = useQuery({
    queryKey: ['checklists', 'set-options', cardLanguage], queryFn: () => getOfficialCollections({ lang: cardLanguage, include_checklist: false }), enabled: isOpen && !setId && languagesReady,
  })
  const { data: lists = [] } = useQuery({
    queryKey: ['checklists', 'list-targets'], queryFn: () => getChecklistLists(),
    enabled: isOpen && !listId && !selectionOnly && editable && !publicMode,
  })
  const trade = tradeBinder ?? lists.find(item => item.id === activeListId)?.is_trade_binder
  const { data, isLoading, isError, isFetching } = useQuery({
    queryKey: [publicMode ? 'cart-catalogue' : 'checklists', 'catalogue', deferredSearch, cardLanguage, page, pageSize, sort, activeListId, activeSetId, currency, pricePrimaryField, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: ({ signal }) => (publicMode ? getCartCatalogue : getChecklistCatalogue)({ q: deferredSearch, lang: cardLanguage, page, page_size: pageSize, sort, list_id: activeListId || undefined, set_id: activeSetId || undefined, price_field: pricePrimaryField }, { signal }),
    enabled: isOpen && languagesReady,
    placeholderData: (previous, query) => query?.queryKey[3] === cardLanguage
      && query?.queryKey[7] === activeListId && query?.queryKey[8] === activeSetId ? previous : undefined,
    staleTime: 60_000,
    refetchInterval: query => query.state.data?.cards?.some(card => card.pricing_provider === 'PriceCharting' && card.price_status === 'pending') ? 10000 : false,
  })
  const cards = (data?.cards || []).filter(item => item.lang === cardLanguage)
  const details = useCatalogueDetailNavigation({ cards, data, page, pageSize, setPage, fetching: isFetching, error: isError })
  const card = details.card
  const selectableIds = new Set(cards.filter(item => item.inclusion !== 'complete' && item.variants.length).map(item => item.id))
  const selectedIds = selection.items.filter(item => item.inclusion !== 'complete' && item.variants.length).map(item => item.id)
  const updating = isFetching || search !== deferredSearch
  const bulkMutation = useMutation({
    mutationFn: () => addChecklistCards(activeListId, { card_ids: selectedIds }),
    onSuccess: async result => {
      selection.clear()
      await invalidateChecklistState(queryClient)
      toast.success(`${result.added} variants added${result.skipped ? `; ${result.skipped} already included` : ''}`)
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const changeFilter = action => {
    action()
    setPage(1)
  }
  const quickAdd = useMutation({
    mutationFn: ({ item, target }) => addChecklistCards(target, { card_ids: [item.id],
      variants: [{ key: item.variants[0].key, required_quantity: 1, owned_quantity: 0 }] }),
    onSuccess: async result => { toast.success(result.added ? 'Card added' : 'Card already included'); await invalidateChecklistState(queryClient) },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const addCard = item => {
    if (setId) { details.open(item); return }
    if (item.variants.length === 1) quickAdd.mutate({ item, target: activeListId })
    else setVariantCard(item)
  }
  const chooseCard = selectedCard => {
    if (selectionOnly) onSelect?.(selectedCard)
    else details.open(selectedCard)
  }
  const pages = Math.max(1, Math.ceil((data?.total || 0) / pageSize))
  const switchPage = next => { setPage(next) }
  useEffect(() => { if (data && !updating && page > pages) switchPage(pages) }, [data, updating, page, pages])
  const pagination = position => <Pagination page={page} pages={pages} onChange={switchPage} disabled={updating} label="Card search" position={position} />
  const body = (
    <div ref={containerRef} className="catalogue-picker min-w-0 space-y-4">
      {embedded && <ChecklistNav />}
      {embedded && <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold">Card Search</h1>
        {editable && <div className="flex gap-2">
          {settings.scanner_enabled === 'true' && <button type="button" className="btn-ghost p-2" title="Scan cards" aria-label="Scan cards" onClick={() => setScannerOpen(true)}><Camera size={18} /></button>}
          <button type="button" className="btn-ghost" onClick={() => navigate('/scans')}><ScanLine size={16} /> Scan Queue</button>
        </div>}
      </div>}
      <div className="catalogue-filters">
        <label className="relative col-span-full min-w-0">
          <Search size={16} className="pointer-events-none absolute left-3 top-3.5 text-text-muted" />
          <input className="input w-full pl-10" value={search} placeholder="Name, card number, or ID" aria-label="Search database cards"
            onChange={event => changeFilter(() => setSearch(event.target.value))} />
        </label>
        <select className="select w-full sm:w-44" aria-label="Card language" value={cardLanguage} disabled={Boolean(setId) || !languagesReady}
          onChange={event => changeFilter(() => { setLanguage(event.target.value); setSourceSet('') })}>
          {languageOptions.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
        </select>
        {!setId && <SearchableSelect className="w-full" label="Source official set" value={sourceSet} disabled={!languagesReady}
          options={[{ value: '', label: 'All official sets' }, ...sets.filter(item => item.lang === cardLanguage).map(item => ({ value: item.id, label: `${item.name} · ${item.lang?.toUpperCase()}` }))]}
          onChange={value => changeFilter(() => setSourceSet(value))} />}
        <select className="select w-full sm:w-44" aria-label="Card release order" value={sort} onChange={event => changeFilter(() => setSort(event.target.value))}>
          <option value="release_desc">Newest first</option><option value="release_asc">Oldest first</option>
          <option value="number_asc">Card number: Low to high</option><option value="number_desc">Card number: High to low</option>
          <option value="price_asc">Card price: low to high</option><option value="price_desc">Card price: high to low</option>
        </select>
        {editable && !publicMode && !listId && !selectionOnly && <select className="select w-full sm:w-56" aria-label="Target Binder or Deck" value={target}
          onChange={event => changeFilter(() => setTarget(event.target.value))}>
          <option value="">Browse / Official Collections</option>
          {lists.map(item => <option key={item.id} value={item.id}>{item.type === 'deck' ? 'Deck' : 'Binder'}: {item.name}</option>)}
        </select>}
      </div>
      {!selectionOnly && <SelectionToolbar selection={selection} visible={cards.filter(item => !activeListId || selectableIds.has(item.id)).map(item => [item.id, item])} busy={bulkMutation.isPending || cart.busy}
        startActions={embedded && !activeListId ? <SaveViewButton disabled={updating || !languagesReady} definition={{ operation: 'source', sort, source: { scope: 'catalogue', language: cardLanguage, q: deferredSearch, set_id: activeSetId || null, status: 'all', price_currency: currency, public_only: publicMode } }} /> : null}>
        {activeListId && <button type="button" className="btn-primary min-h-11" disabled={!selectedIds.length || updating || bulkMutation.isPending} onClick={() => bulkMutation.mutate()}>
          <Plus size={16} className="shrink-0" /> <span>{trade ? 'Add variants' : 'Add Missing Variants'} ({selectedIds.length})</span>
        </button>}
        <button type="button" className="btn-ghost min-h-11 cart-add-button" disabled={!selection.count || selection.count > 200 || cart.busy} title="Adds the first official variant of each selected card; edit variants in the cart. Maximum 200 cards."
          onClick={() => cart.addSelection(selection.items.map(item => ({ card_id: item.id }))).then(selection.clear).catch(error => toast.error(getApiErrorMessage(error)))}>Add default variants to cart</button>
      </SelectionToolbar>}
      {(!setId && languagesError) && <p role="alert" className="text-brand-red">Could not load card languages.</p>}
      {isError && <p role="alert" className="text-brand-red">Could not load database cards.</p>}
      <div aria-live="polite" className="min-h-5 text-xs text-text-muted">{updating ? <LoadingIndicator compact label="Updating cards" /> : data ? `${data.total || 0} cards found` : ''}</div>
      {pagination('top')}
      {isLoading || (!setId && languagesPending) ? <LoadingIndicator label="Loading cards" /> : (
        <div data-testid="catalogue-card-grid" aria-busy={updating} className={`grid auto-rows-fr items-stretch gap-2 ${updating ? 'opacity-60' : ''}`} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {cards.map(item => (
            <article key={item.id} {...selection.bind(item.id, item, !selectionOnly)} style={{ WebkitTouchCallout: 'none' }} className={`card-summary-container relative flex h-full min-w-0 select-none flex-col rounded-lg border border-border bg-bg-card p-2 ${selection.has(item.id) ? 'outline outline-2 outline-brand-red' : ''}`}>
              {!selectionOnly && selection.active && (!activeListId || selectableIds.has(item.id)) && <div className="absolute left-2 top-2 z-10"><SelectionButton compact className="catalogue-card-selection" label={activeListId ? `Select ${item.name} for bulk add` : `Select ${item.name}`} selected={selection.has(item.id)} disabled={updating || bulkMutation.isPending} onClick={() => selection.toggle(item.id, item)} /></div>}
              <button type="button" className="block w-full" disabled={updating} onClick={() => chooseCard(item)} aria-label={`View ${item.name} variants`}>
                <LoadingImage src={resolveCardImageUrl(item)} alt={item.name} loading="lazy" decoding="async" className="card-grid-image" />
              </button>
              <CardSummary className="my-2" card={item} variants={item.variants} price={<CataloguePrice card={item} />} />
              {!item.variants.length && <span className="mb-1 flex min-h-[24px] items-center text-[10px] text-text-muted">{item.is_custom ? 'No variants' : 'Variants not loaded'}</span>}
              <div className="catalogue-card-actions mt-auto border-t border-border pt-2" data-list-target={Boolean(activeListId)}>
                {!selectionOnly && <CartAddButton card={item} />}
                <div className="catalogue-list-actions">
                {selectionOnly ? <button type="button" className="btn-ghost w-full" disabled={updating} onClick={() => onSelect?.(item)}><Check size={16} /> <span>Select</span></button>
                  : activeListId ? <button type="button" className="btn-ghost min-w-0 flex-1" disabled={updating || quickAdd.isPending || item.inclusion === 'complete' || !item.variants.length}
                    title={item.inclusion === 'complete' ? 'All variants included' : item.variants.length === 1 && !setId ? 'Add this variant as missing' : item.inclusion === 'partial' ? 'Additional variants available' : 'Choose variants'}
                    aria-label={`${item.name}: ${item.inclusion === 'complete' ? 'all variants included' : item.inclusion === 'partial' ? 'additional variants available' : 'add variants'}`}
                    onClick={() => addCard(item)}>{quickAdd.isPending && quickAdd.variables?.item.id === item.id ? <LoadingIndicator compact label="Adding card" /> : item.inclusion === 'complete' ? <Check size={16} /> : item.inclusion === 'partial' ? <Minus size={16} /> : <Plus size={16} />}<span>{item.inclusion === 'complete' ? 'Added' : item.inclusion === 'partial' ? 'More' : 'Add'}</span></button>
                    : <button type="button" className="btn-ghost w-full min-w-0 px-1 py-2 text-xs" disabled={updating || !item.set_ref?.id}
                      onClick={() => { navigate(`/collection/${encodeURIComponent(item.set_ref.id)}`); onClose?.() }}><Library size={16} /> <span>Collection</span></button>}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
      {languagesReady && !isLoading && !cards.length && !isError && <p className="py-10 text-center text-text-muted">No database cards found.</p>}
      {pagination('bottom')}
    </div>
  )
  return <>
    {embedded ? <div className="space-y-4">{body}</div> : <Modal isOpen={isOpen} onClose={onClose} title={selectionOnly ? 'Select Database Card' : 'Add Cards'} size="wide" className="catalogue-picker-dialog" isObscured={Boolean(card || variantCard)}><div className="p-3 sm:p-5">{body}</div></Modal>}
    {variantCard && <VariantPicker key={variantCard.id} card={variantCard} listId={activeListId} tradeBinder={trade} variantsOnly isObscured={Boolean(card)} onShowDetails={() => details.open(variantCard)} onClose={() => setVariantCard(null)} />}
    {card && (editable && !publicMode ? <VariantPicker card={card} listId={activeListId} tradeBinder={trade} collection={Boolean(setId)} navigation={details.navigation} onClose={details.close} /> : <PublicCardDetails card={card} navigation={details.navigation} onClose={details.close} />)}
    {scannerOpen && settings.scanner_enabled === 'true' && <UnifiedCardScanner isOpen onClose={() => setScannerOpen(false)} />}
  </>
}

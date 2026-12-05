import { useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ChevronLeft, ChevronRight, Info, SortAsc, Star, X } from 'lucide-react'
import { getApiErrorMessage, getPokedexSpecies, getPokedexCards, getPublicPokedexCards, updatePokedexEntry } from '../api/client'
import { useSettings } from '../contexts/SettingsContext'
import PokeBallLoader from '../components/PokeBallLoader'
import PokedexLoadError from '../components/PokedexLoadError'
import CardItem, { CardModal } from '../components/CardItem'
import CardPrice from '../components/CardPrice'
import CardSummary from '../components/card-system/CardSummary'
import { isPokedexComplete } from '../utils/pokedexCompletion'
import { compareCardRelease } from '../utils/releaseDates'
import { usePokedexLanguage } from '../hooks/usePokedexLanguage'
import OwnershipButton from '../components/ui/OwnershipButton'
import { resolveCardImageUrl } from '../utils/imageUrl'
import toast from 'react-hot-toast'
import { getNextDetailNavigationState, useDetailBackNavigation, useScrollToTopOnPush } from '../hooks/useListScrollRestoration'
import { CardLegend } from '../components/card-system'
import ImageZoomOverlay from '../components/ImageZoomOverlay'
import { useImagePreview } from '../hooks/useImagePreview'
import { useDetailSequence } from '../hooks/useDetailSequence'
import { useAuth } from '../contexts/AuthContext'
import PublicCardDetails from '../components/checklists/PublicCardDetails'
import ChecklistNav from '../components/checklists/ChecklistNav'
import { useCardSelection } from '../hooks/useCardSelection'
import { useShoppingCart } from '../contexts/ShoppingCartContext'
import SelectionToolbar from '../components/card-system/SelectionToolbar'
import SelectionButton from '../components/ui/SelectionButton'
import LoadingImage from '../components/ui/LoadingImage'
import { CardDisplay } from '../components/card-system'
import CartAddButton from '../components/cart/CartAddButton'
import CardRangeFilter from '../components/ui/CardRangeFilter'
import { displayedCardPrice, matchesRange, rangeState } from '../utils/cardRanges'

function SpeciesArtwork({ species, name }) {
  const handleError = (event) => {
    const image = event.currentTarget
    const stage = image.dataset.fallback
    if (!stage) {
      image.dataset.fallback = 'sprite'
      image.src = species.sprite_url
      image.style.imageRendering = 'pixelated'
      return
    }
    if (stage === 'sprite') {
      image.dataset.fallback = 'placeholder'
      image.src = '/pokeball.svg'
      return
    }
    image.onerror = null
  }
  return (
    <LoadingImage
      key={species.entry_id}
      src={species.artwork_url}
      onError={handleError}
      alt={`${name} official artwork`}
      className="h-44 w-44 max-w-full object-contain sm:h-56 sm:w-56"
    />
  )
}

function compareCardIdentity(a, b) {
  const setA = a.set?.name || a.set_ref?.name || ''
  const setB = b.set?.name || b.set_ref?.name || ''
  return String(setA).localeCompare(String(setB), undefined, { numeric: true, sensitivity: 'base' })
    || String(a.number || '').localeCompare(String(b.number || ''), undefined, { numeric: true, sensitivity: 'base' })
    || String(a.id || '').localeCompare(String(b.id || ''))
}

export function compareCardPrice(a, b, priceField, direction = 'asc') {
  const priceA = displayedCardPrice(a, priceField) == null ? Infinity : Number(displayedCardPrice(a, priceField))
  const priceB = displayedCardPrice(b, priceField) == null ? Infinity : Number(displayedCardPrice(b, priceField))
  const missingA = !Number.isFinite(priceA)
  const missingB = !Number.isFinite(priceB)

  // Unpriced cards always stay at the end, including for descending order.
  if (missingA !== missingB) return missingA ? 1 : -1
  if (!missingA && priceA !== priceB) return direction === 'desc' ? priceB - priceA : priceA - priceB
  return compareCardIdentity(a, b)
}

export default function PokedexSpecies() {
  const { user } = useAuth()
  const editable = user?.role === 'admin'
  const { dexId } = useParams()
  const entryId = String(dexId || '')
  const location = useLocation()
  const { cardLanguage, languages, languagesLoading, languagesError, languagesFailure, retryLanguages, selectLanguage } = usePokedexLanguage()
  const selection = useCardSelection(`species:${entryId}:${cardLanguage}`)
  const cart = useShoppingCart()
  const goBack = useDetailBackNavigation('pokedex', `/pokedex?lang=${cardLanguage || 'en'}`)
  useScrollToTopOnPush()
  const [searchParams, setSearchParams] = useSearchParams()
  const isFormMode = searchParams.get('mode') === 'forms' || entryId.includes(':')
  const { t, settings, pricePrimary, pricePrimaryField } = useSettings()
  const [cardSort, setCardSort] = useState('release_desc')
  const minPrice = searchParams.get('min_price') || '', maxPrice = searchParams.get('max_price') || ''
  const setPriceFilter = (key, value) => setSearchParams(previous => {
    const next = new URLSearchParams(previous)
    if (value) next.set(key, value)
    else next.delete(key)
    return next
  }, { replace: true })
  const { preview, showPreview, closePreview } = useImagePreview()
  const [isReturningToPokedex, setIsReturningToPokedex] = useState(false)
  const returnToPokedex = () => {
    flushSync(() => setIsReturningToPokedex(true))
    goBack()
  }
  const queryClient = useQueryClient()
  const preferenceMutation = useMutation({
    mutationFn: updates => updatePokedexEntry(entryId, updates, { lang: cardLanguage, mode: isFormMode ? 'forms' : 'grouped' }),
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ['pokedex'] }), queryClient.invalidateQueries({ queryKey: ['checklists', 'home'] })]) },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  const speciesQuery = useQuery({
    queryKey: ['pokedex', 'species', editable, entryId, isFormMode, cardLanguage, settings.currency, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: () => getPokedexSpecies(entryId, { lang: cardLanguage, mode: isFormMode ? 'forms' : 'grouped' }),
    enabled: Boolean(entryId && cardLanguage),
    refetchInterval: 30000,
  })

  const cardsQuery = useQuery({
    queryKey: ['pokedex', 'cards', editable, entryId, isFormMode, cardLanguage, settings.currency, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: () => editable ? getPokedexCards({
      ...(isFormMode ? { pokedex_entry_id: entryId } : { dex_id: Number(entryId) }),
      lang: cardLanguage,
      sort_by: 'release_date', sort_order: 'desc',
    }) : getPublicPokedexCards(entryId, { lang: cardLanguage, mode: isFormMode ? 'forms' : 'grouped' }),
    enabled: Boolean(entryId && cardLanguage),
    staleTime: 60_000,
    refetchInterval: 30000,
  })

  const selectedPriceLabel = t(`prices.${pricePrimary}`)

  const cards = useMemo(() => {
    const priceRange = rangeState(minPrice, maxPrice)
    const rows = (cardsQuery.data?.data || []).filter(card => card.lang === cardLanguage && matchesRange(displayedCardPrice(card, pricePrimaryField), priceRange))
    return [...rows].sort((a, b) => {
      if (cardSort === 'release_desc' || cardSort === 'release_asc') return compareCardRelease(a, b, cardSort === 'release_asc' ? 'asc' : 'desc')
      if (cardSort === 'price_desc') return compareCardPrice(a, b, pricePrimaryField, 'desc')
      if (cardSort === 'owned_first') {
        if (Boolean(a.owned) !== Boolean(b.owned)) return a.owned ? -1 : 1
        return compareCardPrice(a, b, pricePrimaryField)
      }
      if (cardSort === 'wishlist_first') {
        if (Boolean(a.wishlisted) !== Boolean(b.wishlisted)) return a.wishlisted ? -1 : 1
        return compareCardPrice(a, b, pricePrimaryField)
      }
      if (cardSort === 'set_number') return compareCardIdentity(a, b)
      return compareCardPrice(a, b, pricePrimaryField)
    })
  }, [cardsQuery.data, cardSort, pricePrimaryField, cardLanguage, minPrice, maxPrice])

  const detailSequence = useDetailSequence(cards, undefined, `${entryId}:${cardLanguage}:${editable}`)
  const detailCard = detailSequence.selected
  const previewSequence = useDetailSequence(cards, undefined, `${entryId}:${cardLanguage}:${editable}`)
  const cardPreview = previewSequence.selected

  if (isReturningToPokedex) {
    return <div className="fixed inset-0 z-40 bg-bg" aria-hidden="true" />
  }

  if (speciesQuery.isLoading || languagesLoading) return <div className="flex justify-center py-20"><PokeBallLoader size={52} /></div>
  if (speciesQuery.isError || languagesError || !speciesQuery.data) return <PokedexLoadError
    error={languagesError ? languagesFailure : speciesQuery.error} busy={speciesQuery.isFetching}
    onRetry={() => languagesError ? retryLanguages() : speciesQuery.refetch()} />

  const species = speciesQuery.data
  const complete = isPokedexComplete(species)
  const name = species.name_en
  const collectionName = languages.find(item => item.code === cardLanguage)?.name || cardLanguage.toUpperCase()
  const queryString = searchParams.toString()
  const suffix = queryString ? `?${queryString}` : ''
  const detailNavigationState = getNextDetailNavigationState(location.state, 'pokedex')

  return (
    <div className="pokedex-page mx-auto w-full space-y-6 pb-28 pt-2">
      <ChecklistNav />
      <button type="button" onClick={returnToPokedex} className="btn-ghost inline-flex items-center gap-2">
        <ArrowLeft size={16} /> {t('common.back')}
      </button>

      <label className="block text-xs font-semibold text-text-secondary">Pokédex collection language
        <select className="select mt-1 w-full sm:w-56" aria-label="Pokédex collection language" value={cardLanguage}
          disabled={preferenceMutation.isPending} onChange={event => selectLanguage(event.target.value)}>
          {languages.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
        </select>
      </label>

      <section className="overflow-hidden rounded-3xl border border-border bg-gradient-to-br from-bg-card to-bg-surface p-5 sm:p-7">
        <div className="grid gap-6 md:grid-cols-[auto_1fr] md:items-center">
          <button type="button" className="flex cursor-zoom-in justify-center rounded-3xl bg-bg-elevated/60 p-4 focus-visible:ring-2 focus-visible:ring-brand-red"
            aria-label={`Enlarge ${name} artwork`} onClick={() => showPreview({ src: species.artwork_url, alt: `${name} artwork` })}>
            <SpeciesArtwork species={species} name={name} />
          </button>
          <div className="min-w-0">
            <p className="text-sm font-black tracking-[0.2em] text-brand-red">{species.display_number}</p>
            <h1 className="mt-1 break-words text-3xl font-black text-text-primary sm:text-4xl">{name}</h1>
            <p className="mt-2 text-sm text-text-muted">Gen {species.generation} · {species.region}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {(species.types || []).map((type) => <span key={type} className="rounded-full border border-border bg-bg-card px-3 py-1 text-xs font-semibold capitalize text-text-secondary">{type}</span>)}
            </div>
            <div className="mt-5 flex flex-wrap gap-3">
              <span className={`rounded-xl border px-3 py-2 text-sm font-bold ${complete ? 'border-green/30 bg-green/10 text-green' : 'border-border bg-bg-card text-text-secondary'}`}>
                {complete ? `✓ ${species.owned_cards} ${t('pokedex.cardsOwned')}` : t('pokedex.missing')}
              </span>
              <span className="rounded-xl border border-border bg-bg-card px-3 py-2 text-sm font-semibold text-text-secondary">
                {species.available_printings} {t('pokedex.printings')}
              </span>
            </div>
            {isFormMode && (species.related_forms || []).length > 1 && (
              <div className="mt-5">
                <p className="mb-2 text-xs font-bold text-text-muted">{t('pokedex.relatedForms')}</p>
                <div className="flex flex-wrap gap-2">
                  {species.related_forms.map((related) => (
                    <Link
                      key={related.entry_id}
                      to={`/pokedex/${encodeURIComponent(related.entry_id)}${suffix}`}
                      state={detailNavigationState}
                      className={`rounded-full border px-3 py-1.5 text-xs font-bold ${related.entry_id === species.entry_id ? 'border-brand-red bg-brand-red/15 text-brand-red' : 'border-border text-text-secondary hover:border-text-muted'}`}
                    >
                      {related.name_en}
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-3 border-t border-border pt-5">
          {species.previous_entry_id ? (
            <Link to={`/pokedex/${species.previous_entry_id}${suffix}`} state={detailNavigationState} className="btn-ghost justify-start gap-2"><ChevronLeft size={17} /> {t('pokedex.previous')}</Link>
          ) : <span />}
          {species.next_entry_id ? (
            <Link to={`/pokedex/${species.next_entry_id}${suffix}`} state={detailNavigationState} className="btn-ghost justify-end gap-2">{t('pokedex.next')} <ChevronRight size={17} /></Link>
          ) : <span />}
        </div>
      </section>

      <section className="space-y-3 rounded-2xl border border-border bg-bg-card p-4 sm:p-5" aria-label="Preferred Pokédex card">
        <h2 className="flex items-center gap-2 text-lg font-bold"><Star size={18} className="text-yellow" /> Preferred card for {collectionName}</h2>
        <p className="text-xs text-text-muted">{editable ? "Choose a card below. This choice and its ownership mark apply only to this language's Pokédex." : "Preferred cards and ownership are chosen by the administrator for this language's Pokédex."}</p>
        {species.preferred_card ? <div className="flex min-w-0 flex-col items-stretch gap-4 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="min-w-0 self-center sm:self-auto"><button type="button" className="cursor-zoom-in rounded-md focus-visible:ring-2 focus-visible:ring-brand-red"
            aria-label={`Enlarge ${species.preferred_card.name} preferred card`} onClick={() => previewSequence.open(species.preferred_card)}>
            <LoadingImage src={resolveCardImageUrl(species.preferred_card)} alt={`${species.preferred_card.name} preferred card`} className="w-24 rounded-md object-contain" />
          </button></div>
          <div className="card-summary-container min-w-0 w-full space-y-2 sm:w-auto sm:flex-1">
            <CardSummary card={species.preferred_card} languageLabel={collectionName} variants={species.preferred_card.variant ? [species.preferred_card.variant] : []} />
            <div role="group" aria-label="Preferred card actions" className="grid gap-2 sm:flex sm:flex-wrap sm:items-center">
              <button type="button" className="btn-ghost h-11 w-full whitespace-nowrap px-3 py-2 text-xs sm:w-auto" onClick={() => detailSequence.open(species.preferred_card)}><Info size={16} className="shrink-0" aria-hidden="true" />Card details</button>
              {editable && <OwnershipButton className="h-11 w-full whitespace-nowrap sm:w-auto" ownedQuantity={complete ? 1 : 0} showCount={false} disabled={preferenceMutation.isPending}
                label={`Owned in ${collectionName} Pokédex`} onChange={quantity => preferenceMutation.mutate({ owned: quantity > 0 })} />}
              <CartAddButton card={species.preferred_card} className="h-11 whitespace-nowrap sm:w-auto sm:px-3" />
            </div>
            {!editable && <p className="text-sm font-semibold text-text-secondary">{complete ? 'Owned' : 'Missing'} in {collectionName} Pokédex</p>}
          </div>
          {editable && <button type="button" className="btn-ghost p-2" aria-label="Clear preferred card" title="Clear preferred card"
            disabled={preferenceMutation.isPending} onClick={() => preferenceMutation.mutate({ preferred_card_id: null })}><X size={16} /></button>
          }
        </div> : <>
          <p className="text-sm text-text-muted">{species.preferred_card_id ? 'The saved card is unavailable. Choose another card or clear the preference.' : 'No preferred card selected yet.'}</p>
          {editable && species.preferred_card_id && <button type="button" className="btn-ghost" disabled={preferenceMutation.isPending}
            onClick={() => preferenceMutation.mutate({ preferred_card_id: null })}>Clear preferred card</button>}
        </>}
      </section>

      <section className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-2xl font-black text-text-primary">{t('pokedex.availableCards')}</h2>
            <p className="text-sm text-text-muted">{cardsQuery.data?.total_count ?? cards.length} {t('pokedex.printings')}</p>
          </div>
          <div className="flex min-w-0 flex-col gap-2 sm:items-end">
            <label className="flex items-center gap-2 text-xs text-text-muted">
              <SortAsc size={15} aria-hidden="true" />
              <span>{t('pokedex.sortBy')}</span>
              <select
                className="select w-48 py-1.5 text-sm"
                aria-label="Pokédex card order"
                value={cardSort}
                onChange={(event) => setCardSort(event.target.value)}
              >
                <option value="release_desc">Release: Newest first</option>
                <option value="release_asc">Release: Oldest first</option>
                <option value="price_asc">{selectedPriceLabel}: {t('pokedex.sortLowToHigh')}</option>
                <option value="price_desc">{selectedPriceLabel}: {t('pokedex.sortHighToLow')}</option>
                <option value="owned_first">{t('pokedex.sortOwnedFirst')}</option>
                <option value="wishlist_first">{t('pokedex.sortWishlistFirst')}</option>
                <option value="set_number">{t('pokedex.sortSetNumber')}</option>
              </select>
            </label>
          </div>
        </div>
        <CardRangeFilter label={`Card price (${settings.currency || 'EUR'})`} from={minPrice} to={maxPrice} onFromChange={value => setPriceFilter('min_price', value)} onToChange={value => setPriceFilter('max_price', value)} />
        {(minPrice || maxPrice) && <p role="status" className="text-xs text-text-muted">{cards.length} of {cardsQuery.data?.data?.length || 0} cards match the price range.</p>}
        {cards.length > 0 && <CardLegend />}
        {cardsQuery.isLoading && <div className="flex justify-center py-16"><PokeBallLoader size={44} /></div>}
        {cardsQuery.isError && <PokedexLoadError error={cardsQuery.error} busy={cardsQuery.isFetching} onRetry={() => cardsQuery.refetch()} />}
        {!cardsQuery.isLoading && !cardsQuery.isError && cards.length === 0 && (
          <p className="rounded-2xl border border-border bg-bg-card p-6 text-center text-text-muted">{t('pokedex.noCards')}</p>
        )}
        <SelectionToolbar selection={selection} visible={cards.map(item => [item.id, item])} busy={cart.busy}>
          <button type="button" className="btn-ghost cart-add-button" disabled={!selection.count || selection.count > 200 || cart.busy} title="Adds the first official variant of each card; edit variants in the cart." onClick={() => cart.addSelection(selection.items.map(item => ({ card_id: item.id }))).then(selection.clear).catch(error => toast.error(getApiErrorMessage(error)))}>Add default variants to cart</button>
        </SelectionToolbar>
        <div className="pokedex-card-grid grid grid-cols-2 gap-3" aria-label="Available Pokémon cards">
          {cards.map(card => {
            const preferred = species.preferred_card_id === card.id
            return <article key={card.id} {...selection.bind(card.id, card)} style={{ WebkitTouchCallout: 'none' }} className={`card-summary-container relative min-w-0 space-y-2 rounded-lg ${selection.has(card.id) ? 'outline outline-2 outline-brand-red' : ''}`}>
              {selection.active && <div className="absolute left-2 top-2 z-10"><SelectionButton compact label={`Select ${card.name}`} selected={selection.has(card.id)} onClick={() => selection.toggle(card.id, card)} /></div>}
              {editable ? <CardItem card={preferred ? { ...card, owned: complete, owned_quantity: complete ? 1 : 0, owned_variants: [] } : card} showActions={false} dimWhenUnowned imageOpensPreview onOpenDetails={detailSequence.open} onOpenPreview={previewSequence.open} /> : <><CardDisplay card={{ ...card, owned: preferred && complete }} image={resolveCardImageUrl(card)} dimWhenUnowned onClick={() => previewSequence.open(card)} /><button type="button" className="btn-ghost w-full text-xs" onClick={() => detailSequence.open(card)}>Card details</button></>}
              {editable ? <button type="button" className={`btn-ghost w-full px-2 py-2 text-xs ${preferred ? 'border-yellow/50 text-yellow' : ''}`}
                aria-label={`Set ${card.name} #${card.number} as preferred`} aria-pressed={preferred}
                disabled={preferenceMutation.isPending || preferred} onClick={() => preferenceMutation.mutate({ preferred_card_id: card.id })}>
                <Star size={14} className={preferred ? 'fill-current' : ''} /> {preferred ? 'Preferred card' : 'Set preferred'}
              </button> : preferred && <p className="text-center text-xs font-semibold text-yellow">Preferred card</p>}
            </article>
          })}
        </div>
      </section>
      {detailCard && (editable ? <CardModal card={detailCard} onClose={detailSequence.close} navigation={detailSequence.navigation} /> : <PublicCardDetails card={detailCard} onClose={detailSequence.close} navigation={detailSequence.navigation} />)}
      {cardPreview && <ImageZoomOverlay src={resolveCardImageUrl(cardPreview, 'large')} alt={cardPreview.name} onClose={previewSequence.close} navigation={previewSequence.navigation} caption={<CardPrice card={cardPreview} />} />}
      {preview && <ImageZoomOverlay src={preview.src} alt={preview.alt} onClose={closePreview} caption={preview.card ? <CardPrice card={preview.card} /> : null} />}
    </div>
  )
}

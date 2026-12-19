import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Check, ChevronDown, ChevronRight, Printer, Search, Star, ZoomIn } from 'lucide-react'
import clsx from 'clsx'
import { bulkPokedexOwnership, getApiErrorMessage, getPokedex, getPokedexBinderMode } from '../api/client'
import toast from 'react-hot-toast'
import { useCardSelection } from '../hooks/useCardSelection'
import { useShoppingCart } from '../contexts/ShoppingCartContext'
import { useAuth } from '../contexts/AuthContext'
import SelectionToolbar from '../components/card-system/SelectionToolbar'
import SelectionButton from '../components/ui/SelectionButton'
import LoadingImage from '../components/ui/LoadingImage'
import LoadingIndicator from '../components/ui/LoadingIndicator'
import PageContainer from '../components/ui/PageContainer'
import { useSettings } from '../contexts/SettingsContext'
import PokeBallLoader from '../components/PokeBallLoader'
import PokedexLoadError from '../components/PokedexLoadError'
import PokedexGenerationFilter, { POKEDEX_GENERATIONS } from '../components/PokedexGenerationFilter'
import { usePokedexLanguage } from '../hooks/usePokedexLanguage'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { resolveCardImageUrl } from '../utils/imageUrl'
import CardPrice from '../components/CardPrice'
import CardSummary from '../components/card-system/CardSummary'
import { isPokedexComplete } from '../utils/pokedexCompletion'
import { PokedexVisibilityButton } from '../components/PokedexVisibility'
import ChecklistNav from '../components/checklists/ChecklistNav'
import ImageZoomOverlay from '../components/ImageZoomOverlay'
import ProxyGenerator from '../components/checklists/ProxyGenerator'
import BinderPlannerView from '../components/binder-planner/BinderPlannerView'
import { useImagePreview } from '../hooks/useImagePreview'
import { getSavedListScrollPosition, isSavedPositionForLocation, useListScrollRestoration } from '../hooks/useListScrollRestoration'
import {
  POKEDEX_FORM_FAMILIES,
  getPokedexFormFamily,
  getPokedexGeneration,
  getPokedexMode,
  normalizePokedexSearchParams,
  setPokedexFormFamily,
  setPokedexGeneration,
  setPokedexMode,
} from '../utils/pokedexUrlState'

function SpeciesImage({ entry, name }) {
  const handleError = (event) => {
    const image = event.currentTarget
    const stage = image.dataset.fallback
    if (!stage) {
      image.dataset.fallback = 'artwork'
      image.src = entry.preferred_card ? entry.artwork_url : entry.sprite_url
      return
    }
    if (stage === 'artwork') {
      image.dataset.fallback = 'placeholder'
      image.src = '/pokeball.svg'
      return
    }
    image.onerror = null
  }
  return (
    <LoadingImage
      key={`${entry.entry_id}:${entry.preferred_card?.id || 'artwork'}`}
      src={entry.preferred_card ? resolveCardImageUrl(entry.preferred_card) : entry.artwork_url}
      alt={`${name} ${entry.preferred_card ? 'preferred card' : 'artwork'}`}
      loading="lazy"
      decoding="async"
      onError={handleError}
      className={entry.preferred_card ? 'card-grid-image' : 'mx-auto block aspect-square w-full max-w-36 object-contain'}
    />
  )
}

function PokemonTile({ entry, onClick, onPreview, t, selection }) {
  const name = entry.name_en
  const owned = isPokedexComplete(entry)
  return (
    <article
      {...selection.bind(entry.entry_id, entry)}
      style={{ WebkitTouchCallout: 'none' }}
      id={`pokemon-${entry.entry_id}`}
      data-scroll-anchor={`pokemon-${entry.entry_id}`}
      className={clsx(
        'pokedex-tile card-summary-container group relative flex min-w-0 flex-col rounded-2xl border p-3 text-left transition-all hover:-translate-y-0.5 hover:shadow-lg focus:outline-hidden focus:ring-2 focus:ring-brand-red',
        selection.has(entry.entry_id) && 'outline outline-2 outline-brand-red',
        owned
          ? 'border-green/30 bg-gradient-to-b from-green/10 to-bg-card'
          : 'border-border bg-bg-card hover:border-text-muted'
      )}
    >
      {selection.active && <div className="absolute left-2 top-2 z-10"><SelectionButton compact label={`Select ${name}`} selected={selection.has(entry.entry_id)} onClick={() => selection.toggle(entry.entry_id, entry)} /></div>}
      {owned && (
        <span role="img" aria-label={`${name} preferred card marked owned`} className="pointer-events-none absolute right-2 top-2 z-10 inline-flex h-6 w-6 items-center justify-center rounded-full bg-green text-black shadow">
          <Check size={15} strokeWidth={3} aria-hidden="true" />
        </span>
      )}
      <button type="button" onClick={onPreview} aria-label={`Enlarge ${name} ${entry.preferred_card ? 'preferred card' : 'artwork'}`}
        className={clsx('relative block w-full cursor-zoom-in rounded-lg transition-opacity focus-visible:ring-2 focus-visible:ring-brand-red', !owned && 'opacity-65 group-hover:opacity-90')}>
        <SpeciesImage entry={entry} name={name} />
        <ZoomIn size={14} aria-hidden="true" className="absolute bottom-1 right-1 rounded bg-bg/80 text-text-secondary" />
      </button>
      {entry.preferred_card ? <CardSummary className="pokedex-card-summary mt-3" heading="h3" card={entry.preferred_card} name={name} detail={entry.display_number}
        onNameClick={onClick} nameLabel={`${entry.display_number} ${name}, ${owned ? t('pokedex.owned') : t('pokedex.missing')}`}
        variants={entry.preferred_card.variant ? [entry.preferred_card.variant] : []} accessory={<span className="inline-flex max-w-full items-center gap-1 text-[10px] text-yellow" title="Preferred card"><Star size={11} className="shrink-0 fill-current" /><span className="truncate">Preferred card</span></span>} /> : <button type="button" onClick={onClick} className="mt-2 block w-full rounded-lg text-left focus-visible:ring-2 focus-visible:ring-brand-red"
        aria-label={`${entry.display_number} ${name}, ${owned ? t('pokedex.owned') : t('pokedex.missing')}`}>
      <p className="text-[10px] font-black tracking-[0.15em] text-text-muted">
        {entry.display_number}
      </p>
      <h3 className="mt-0.5 truncate text-sm font-bold text-text-primary">{name}</h3>
      </button>}
      <div className="mt-auto space-y-0.5 pt-2 text-[10px]">
        <p className={owned ? 'font-semibold text-green' : 'font-semibold text-text-secondary'}>
          {owned
            ? `✓ ${entry.owned_cards} ${t('pokedex.cardsOwned')}`
            : t('pokedex.missing')}
        </p>
        <p className="text-text-muted">
          {entry.available_printings > 0
            ? `${entry.available_printings} ${t('pokedex.printings')}`
            : t('pokedex.noPrintings')}
        </p>
      </div>
    </article>
  )
}

export default function Pokedex() {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const { t, settings } = useSettings()
  const [generatingProxies, setGeneratingProxies] = useState(false)
  const [viewTab, setViewTab] = useState('pokedex')
  const [expandedGens, setExpandedGens] = useState({})
  const [genViewTabs, setGenViewTabs] = useState({})
  const { data: pokedexBinderMode = settings.pokedex_binder_mode === 'national' ? 'national' : 'per_generation' } = useQuery({
    queryKey: ['binder-planner-pokedex-mode'],
    queryFn: getPokedexBinderMode,
    staleTime: 60_000,
  })
  const isNationalBinderMode = pokedexBinderMode === 'national'
  const { preview, showPreview, closePreview } = useImagePreview()
  const { cardLanguage, languages, languagesLoading, languagesError, languagesFailure, retryLanguages, selectLanguage } = usePokedexLanguage()
  // Keep the URL as the source of truth so browser Back/Forward updates both
  // the active filter and the query without requiring the page to remount.
  const generation = getPokedexGeneration(searchParams)
  const mode = getPokedexMode(searchParams)
  const formFamily = getPokedexFormFamily(searchParams)
  const selection = useCardSelection(`pokedex:${cardLanguage}:${mode}`)
  const cart = useShoppingCart()
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const [selectionBusy, setSelectionBusy] = useState(false)
  const markSelected = async owned => {
    setSelectionBusy(true)
    try { await bulkPokedexOwnership(selection.items.map(item => item.entry_id), owned, { lang: cardLanguage, mode }); selection.clear(); await Promise.all([queryClient.invalidateQueries({ queryKey: ['pokedex'] }), queryClient.invalidateQueries({ queryKey: ['checklists', 'home'] })]) }
    catch (error) { toast.error(getApiErrorMessage(error)) }
    finally { setSelectionBusy(false) }
  }
  const searchParamsKey = searchParams.toString()
  useEffect(() => {
    const normalized = normalizePokedexSearchParams(new URLSearchParams(searchParamsKey))
    if (normalized.toString() !== searchParamsKey) {
      setSearchParams(normalized, { replace: true })
    }
  }, [searchParamsKey, setSearchParams])
  // The list remounts after Back. Restore non-URL filters before its query runs
  // so the saved Pokémon anchor is present when scroll restoration occurs.
  const savedPosition = getSavedListScrollPosition('pokedex')
  const savedListState = isSavedPositionForLocation(savedPosition, location)
    ? savedPosition.listState
    : null
  const [status, setStatus] = useState(
    ['all', 'owned', 'missing', 'missing_preferred'].includes(savedListState?.status) ? savedListState.status : 'all'
  )
  const [search, setSearch] = useState(
    typeof savedListState?.search === 'string' ? savedListState.search : ''
  )
  const listState = useMemo(() => ({ status, search }), [search, status])
  const deferredSearch = useDebouncedValue(search.trim(), 250)

  const { data, error: entriesFailure, refetch: retryEntries, isFetching: entriesFetching, isLoading: entriesLoading, isError: entriesError } = useQuery({
    queryKey: ['pokedex', generation, mode, formFamily, status, deferredSearch, cardLanguage, settings.currency, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: ({ signal }) => getPokedex({
      generation: generation || undefined,
      status,
      search: deferredSearch || undefined,
      lang: cardLanguage,
      mode,
      form_family: formFamily,
    }, { signal }),
    staleTime: 60_000,
    refetchInterval: 30000,
    enabled: Boolean(cardLanguage),
  })
  const isLoading = entriesLoading || languagesLoading
  const isError = entriesError || languagesError

  const entries = isError ? [] : data?.entries || []
  const { saveScrollPosition, createDetailNavigationState } = useListScrollRestoration({
    key: 'pokedex',
    isReady: !isLoading && !isError && entries.length > 0,
    listState,
  })
  const grouped = useMemo(() => {
    if (generation || search.trim()) return [{ generation, entries }]
    return POKEDEX_GENERATIONS.map((item) => ({
      generation: item.id,
      entries: entries.filter((entry) => entry.generation === item.id),
    })).filter((group) => group.entries.length)
  }, [entries, generation, search])

  const summary = (!isError && data?.summary) || { total: 0, owned: 0, missing: 0 }
  const progress = summary.total ? Math.round((summary.owned / summary.total) * 100) : 0
  const scope = generation ? POKEDEX_GENERATIONS.find((item) => item.id === generation) : null
  const selectGeneration = (value) => {
    setSearchParams(setPokedexGeneration(searchParams, value))
  }
  const selectMode = (value) => setSearchParams(setPokedexMode(searchParams, value))
  const selectFormFamily = (value) => setSearchParams(setPokedexFormFamily(searchParams, value))

  return (
    <PageContainer size="wide" data-scroll-list="pokedex" className="pokedex-page pb-24">
      <ChecklistNav />
      <section className="rounded-3xl border border-border bg-gradient-to-br from-bg-card to-bg-surface p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.2em] text-brand-red">PokeVault</p>
            <h1 className="mt-1 text-3xl font-black text-text-primary">
              {scope ? `${scope.region} Pokédex` : t('pokedex.title')}
            </h1>
            <p className="mt-1 text-sm text-text-secondary">{t('pokedex.subtitle')}</p>
            <div className="mt-3 flex flex-wrap gap-2"><button type="button" className="btn-ghost" disabled={!cardLanguage} onClick={() => setGeneratingProxies(true)}><Printer size={16} /> Generate proxies</button><PokedexVisibilityButton /></div>
          </div>
          <div className="min-w-0 rounded-2xl border border-border bg-bg-card p-3 sm:min-w-52">
            <div className="flex items-end justify-between gap-3">
              <span className="text-2xl font-black text-text-primary">{summary.owned}/{summary.total}</span>
              <span className="text-xs font-semibold text-text-muted">{progress}% {t('pokedex.collected')}</span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-bg-elevated">
              <div className="h-full rounded-full bg-green transition-all" style={{ width: `${progress}%` }} />
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-3 rounded-2xl border border-border bg-bg-surface p-3 sm:p-4">
        <label className="block text-xs font-semibold text-text-secondary">Pokédex collection language
          <select className="select mt-1 w-full sm:w-56" aria-label="Pokédex collection language" value={cardLanguage}
            disabled={!cardLanguage || languagesLoading} onChange={event => selectLanguage(event.target.value)}>
            {languages.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
          </select>
        </label>
        <p className="text-xs text-text-muted">Each language has its own progress, preferred cards, and ownership marks.</p>
        <label className="relative block">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" size={18} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('pokedex.searchPlaceholder')}
            className="input w-full pl-10"
            aria-label={t('pokedex.searchPlaceholder')}
          />
        </label>

        <PokedexGenerationFilter
          generation={generation}
          onSelectGeneration={selectGeneration}
          t={t}
        />

        {isNationalBinderMode && (
          <div className="flex flex-wrap gap-2 border-t border-border pt-3" role="tablist" aria-label="Pokédex view mode">
            <button
              type="button"
              role="tab"
              aria-selected={viewTab === 'pokedex'}
              onClick={() => setViewTab('pokedex')}
              className={clsx(
                'rounded-full border px-4 py-1.5 text-xs font-bold transition-colors',
                viewTab === 'pokedex' ? 'border-brand-red bg-brand-red/20 text-brand-red' : 'border-border text-text-secondary hover:bg-bg-elevated',
              )}
            >
              {t('pokedex.national')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewTab === 'planner'}
              onClick={() => setViewTab('planner')}
              className={clsx(
                'rounded-full border px-4 py-1.5 text-xs font-bold transition-colors',
                viewTab === 'planner' ? 'border-brand-red bg-brand-red/20 text-brand-red' : 'border-border text-text-secondary hover:bg-bg-elevated',
              )}
            >
              Binder Planner
            </button>
          </div>
        )}

        {(!isNationalBinderMode || viewTab === 'pokedex') && <>
        <div className="space-y-2">
          <p className="text-xs font-bold text-text-muted">{t('pokedex.completionMode')}</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('pokedex.completionMode')}>
            {['grouped', 'forms'].map((value) => (
              <button
                type="button"
                key={value}
                onClick={() => selectMode(value)}
                aria-pressed={mode === value}
                className={clsx('rounded-xl border px-3 py-1.5 text-xs font-bold', mode === value ? 'border-brand-red/40 bg-brand-red/15 text-brand-red' : 'border-border text-text-secondary')}
              >
                {t(`pokedex.${value}`)}
              </button>
            ))}
          </div>
        </div>

        {mode === 'forms' && (
          <div className="space-y-2">
            <p className="text-xs font-bold text-text-muted">{t('pokedex.formFilter')}</p>
            <div className="flex max-w-full gap-2 overflow-x-auto pb-1" role="group" aria-label={t('pokedex.formFilter')}>
              {POKEDEX_FORM_FAMILIES.map((value) => (
                <button
                  type="button"
                  key={value}
                  onClick={() => selectFormFamily(value)}
                  aria-pressed={formFamily === value}
                  className={clsx('whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-bold', formFamily === value ? 'border-green/40 bg-green/15 text-green' : 'border-border text-text-secondary')}
                >
                  {t(`pokedex.form_${value}`)}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2" role="group" aria-label="Ownership filter">
          {['all', 'owned', 'missing', 'missing_preferred'].map((value) => (
            <button
              type="button"
              key={value}
              onClick={() => setStatus(value)}
              aria-pressed={status === value}
              className={clsx('min-h-11 whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-bold', status === value ? 'border-green/40 bg-green/15 text-green' : 'border-border text-text-secondary')}
            >
              {t(`pokedex.${value}`)}
            </button>
          ))}
        </div>
        </>}
      </section>

      {isNationalBinderMode && viewTab === 'planner' ? (
        <BinderPlannerView
          sourceKind="pokedex"
          sourceId="national"
          defaultTitle="National Pokédex Binder"
        />
      ) : <>
      {isLoading && <div className="flex justify-center py-16"><PokeBallLoader size={48} /></div>}
      {isError && <PokedexLoadError error={languagesError ? languagesFailure : entriesFailure} busy={entriesFetching}
        onRetry={() => languagesError ? retryLanguages() : retryEntries()} />}
      {!isLoading && !isError && entries.length === 0 && <p className="py-12 text-center text-text-muted">{t('common.noResults')}</p>}

      <SelectionToolbar selection={selection} visible={entries.map(item => [item.entry_id, item])} busy={selectionBusy || cart.busy}>
        {user?.role === 'admin' && <><button type="button" className="btn-ghost text-green" disabled={!selection.count || selection.items.some(item => !item.preferred_card) || selectionBusy} onClick={() => markSelected(true)}>Mark preferred cards owned</button><button type="button" className="btn-ghost" disabled={!selection.count || selection.items.some(item => !item.preferred_card) || selectionBusy} onClick={() => markSelected(false)}>Mark preferred cards missing</button></>}
        <button type="button" className="btn-ghost cart-add-button" disabled={!selection.count || selection.count > 200 || selection.items.some(item => !item.preferred_card) || cart.busy} onClick={() => cart.addSelection(selection.items.map(item => ({ card_id: item.preferred_card.id }))).then(selection.clear).catch(error => toast.error(getApiErrorMessage(error)))}>Add preferred cards to cart</button>
        <button type="button" className="btn-ghost" disabled={!selection.count} onClick={() => setGeneratingProxies(selection.items)}>Selected proxies</button>
        {selection.items.some(item => !item.preferred_card) && <p className="w-full text-xs text-text-muted">Choose a preferred card for each entry before marking ownership or adding to the cart.</p>}
        {selectionBusy && <LoadingIndicator compact label="Saving selection" />}
      </SelectionToolbar>
      {!isLoading && grouped.map((group) => {
        const info = POKEDEX_GENERATIONS.find((item) => item.id === group.generation)
        const genId = group.generation
        const autoExpanded = Boolean(generation || search.trim())
        const isExpanded = genId ? (expandedGens[genId] ?? autoExpanded) : true
        const genTab = genId ? (genViewTabs[genId] || 'pokemon') : 'pokemon'
        const ownedInGen = group.entries.filter(item => isPokedexComplete(item)).length
        const toggleGenExpanded = () => {
          if (!genId) return
          setExpandedGens(prev => ({ ...prev, [genId]: !(prev[genId] ?? autoExpanded) }))
        }
        const selectGenTab = nextTab => {
          if (!genId) return
          setGenViewTabs(prev => ({ ...prev, [genId]: nextTab }))
          setExpandedGens(prev => ({ ...prev, [genId]: true }))
        }
        return (
          <section key={genId || 'results'} className="space-y-3">
            {info && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-bg-card px-3.5 py-2.5">
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={toggleGenExpanded}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                >
                  {isExpanded
                    ? <ChevronDown size={18} className="shrink-0 text-text-muted" aria-hidden="true" />
                    : <ChevronRight size={18} className="shrink-0 text-text-muted" aria-hidden="true" />}
                  <div className="min-w-0">
                    <h2 className="text-base font-black text-text-primary sm:text-lg">{info.region}</h2>
                    <p className="text-xs text-text-muted">
                      Gen {info.id} · {info.range} · {ownedInGen}/{group.entries.length} owned
                    </p>
                  </div>
                </button>
                {!isNationalBinderMode && (
                  <div className="flex items-center gap-1.5" role="tablist" aria-label={`Gen ${info.id} ${info.region} view`}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={genTab === 'pokemon'}
                      onClick={() => selectGenTab('pokemon')}
                      className={clsx(
                        'rounded-full border px-3 py-1 text-xs font-bold transition-colors',
                        genTab === 'pokemon' ? 'border-brand-red bg-brand-red/20 text-brand-red' : 'border-border text-text-secondary hover:bg-bg-elevated',
                      )}
                    >
                      Pokémon
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={genTab === 'planner'}
                      onClick={() => selectGenTab('planner')}
                      className={clsx(
                        'rounded-full border px-3 py-1 text-xs font-bold transition-colors',
                        genTab === 'planner' ? 'border-brand-red bg-brand-red/20 text-brand-red' : 'border-border text-text-secondary hover:bg-bg-elevated',
                      )}
                    >
                      Binder Planner
                    </button>
                  </div>
                )}
              </div>
            )}
            {isExpanded && (
              !isNationalBinderMode && info && genTab === 'planner' ? (
                <BinderPlannerView
                  sourceKind="pokedex"
                  sourceId={`gen:${info.id}`}
                  defaultTitle={`Gen ${info.id} ${info.region} Binder`}
                />
              ) : (
                <div className="pokedex-card-grid grid grid-cols-2 gap-3">
                  {group.entries.map((entry) => (
                    <PokemonTile
                      key={entry.entry_id}
                      entry={entry}
                      selection={selection}
                      t={t}
                      onPreview={() => showPreview({ src: entry.preferred_card ? resolveCardImageUrl(entry.preferred_card, 'large') : entry.artwork_url, alt: entry.preferred_card ? `${entry.name_en} preferred card` : `${entry.name_en} artwork`, card: entry.preferred_card })}
                      onClick={() => {
                        const anchorId = `pokemon-${entry.entry_id}`
                        saveScrollPosition(anchorId, listState)
                        const detailParams = new URLSearchParams()
                        detailParams.set('lang', cardLanguage)
                        if (generation) detailParams.set('generation', String(generation))
                        if (mode === 'forms') detailParams.set('mode', 'forms')
                        if (mode === 'forms' && formFamily !== 'all') detailParams.set('form', formFamily)
                        const query = detailParams.toString()
                        navigate(`/pokedex/${encodeURIComponent(entry.entry_id)}${query ? `?${query}` : ''}`, {
                          state: createDetailNavigationState(anchorId),
                        })
                      }}
                    />
                  ))}
                </div>
              )
            )}
          </section>
        )
      })}
      </>}
      {generatingProxies && <ProxyGenerator key={`${cardLanguage}:${mode}:${formFamily}`} name={`Pokédex ${cardLanguage.toUpperCase()}`}
        selectedPokedexEntries={Array.isArray(generatingProxies) ? generatingProxies : undefined} initialScope="all" pokedexContext={{ language: cardLanguage, generation, mode, formFamily }} onClose={() => setGeneratingProxies(false)} />}
      {preview && <ImageZoomOverlay src={preview.src} alt={preview.alt} onClose={closePreview} caption={preview.card ? <CardPrice card={preview.card} /> : null} />}
    </PageContainer>
  )
}

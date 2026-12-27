import { useMemo, useState } from 'react'
import LoadingImage from '../ui/LoadingImage'
import LoadingIndicator from '../ui/LoadingIndicator'
import PageContainer from '../ui/PageContainer'
import PageHeader from '../ui/PageHeader'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Layers, Search } from 'lucide-react'
import { getOfficialCollectionLanguages, getOfficialCollections } from '../../api/client'
import { useSettings } from '../../contexts/SettingsContext'
import { resolveSetImageUrl } from '../../utils/imageUrl'
import { groupCollectionsBySeries, sortCollectionsLikeTcgCollector } from '../../utils/setPresentation'
import { TCGDEX_LANGUAGES, normalizeTcgdexLanguage } from '../../utils/tcgdexLanguages'
import ChecklistNav from './ChecklistNav'
import PriceValue from '../PriceValue'
import SetReleaseDate from '../SetReleaseDate'
import CollectionProgress, { collectionProgress } from './CollectionProgress'
import CollectionValueBadge from './CollectionValueBadge'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { useDynamicFilterUrlState } from '../../hooks/useDynamicFilterUrlState'

const SEARCH_FILTER = { search: { param: 'q', default: '' } }

function CollectionTile({ item, onOpen }) {
  const checklist = item.checklist
  const collected = checklist ? (checklist.collected_quantity ?? checklist.owned_quantity ?? 0) : 0
  const required = checklist?.required_quantity ?? item.total ?? 0
  const ownedCopies = checklist?.owned_quantity ?? 0
  const progress = collectionProgress(collected, required)
  const started = collected > 0 || ownedCopies > 0
  const hasOwnedValue = Boolean(
    started
    || (checklist?.owned_value ?? 0) > 0
    || (checklist?.owned_value_quote?.amount ?? 0) > 0,
  )
  const progressLabel = checklist ? `${collected} / ${required}` : `${item.total || 0} cards`
  const progressTitle = checklist
    ? `${collected}/${required} variants collected · ${ownedCopies} owned ${ownedCopies === 1 ? 'copy' : 'copies'}`
    : `${item.total || 0} cards`

  const tileAccent = progress.complete
    ? 'border-green/45 bg-gradient-to-b from-green/[0.06] to-bg-card hover:border-green/70'
    : started
      ? 'border-orange-500/35 hover:border-orange-400/60'
      : 'border-border hover:border-yellow/50'

  return (
    <article
      data-testid="collection-tile"
      data-completion={progress.complete ? 'complete' : started ? 'started' : 'empty'}
      className={`flex h-full min-w-0 flex-col rounded-2xl border bg-bg-card p-3.5 transition-colors ${tileAccent}`}
    >
      <button type="button" className="block w-full text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-red rounded-xl" onClick={onOpen}>
        <div className="flex h-14 w-full items-center justify-center overflow-hidden rounded-xl bg-bg-elevated/45 px-3 py-1.5 [&>span]:w-full">
          <LoadingImage src={resolveSetImageUrl(item, 'logo') || '/pokeball.svg'} alt={item.name} loading="lazy" className="h-11 w-full object-contain" />
        </div>
        <div className="mt-2.5 flex min-w-0 items-center justify-between gap-1.5">
          <h2 className="min-w-0 flex-1 truncate text-sm font-bold leading-snug text-text-primary" title={item.name}>{item.name}</h2>
          {progress.complete ? (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-green/40 bg-green/15 px-1.5 py-0.5 text-[10px] font-bold leading-none text-green" title="Set complete">
              <Check size={10} strokeWidth={3} aria-hidden="true" />
              {item.lang?.toUpperCase()}
            </span>
          ) : (
            <span className="shrink-0 rounded-md border border-border bg-bg-elevated px-1.5 py-0.5 text-[10px] font-semibold leading-none text-text-muted">
              {item.lang?.toUpperCase()}
            </span>
          )}
        </div>
        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] leading-tight text-text-muted">
          {item.series && <span className="min-w-0 truncate" title={item.series}>{item.series}</span>}
          {item.series && item.release_date && <span className="shrink-0 text-text-muted/50" aria-hidden="true">·</span>}
          <SetReleaseDate releaseDate={item.release_date} compact className="shrink-0 text-[11px] leading-tight" />
        </div>
      </button>

      <div className="mt-auto space-y-2.5 pt-3">
        <div className="grid grid-cols-2 divide-x divide-border/70 rounded-xl border border-border/80 bg-bg-elevated/40">
          <div className="min-w-0 px-2.5 py-2">
            <p className="truncate text-[10px] font-semibold uppercase tracking-wider text-text-muted">Owned</p>
            <div className="mt-0.5 truncate text-xs font-bold tabular-nums">
              {hasOwnedValue ? (
                <PriceValue className="text-green" amount={checklist?.owned_value || 0} quote={checklist?.owned_value_quote} currency={checklist?.currency} />
              ) : (
                <span className="font-medium text-text-muted/80" title="No owned cards yet">—</span>
              )}
            </div>
          </div>
          <CollectionValueBadge setId={item.id} compact />
        </div>
        <CollectionProgress
          name={item.name}
          ownedQuantity={collected}
          requiredQuantity={required}
          label={progressLabel}
          labelTitle={progressTitle}
        />
      </div>
    </article>
  )
}

export default function CollectionsOverview() {
  const navigate = useNavigate()
  const { filters, updateFilter, searchParams, setSearchParams } = useDynamicFilterUrlState(SEARCH_FILTER)
  const { pricePrimaryField, currency, settings } = useSettings()
  const search = filters.search
  const deferredSearch = useDebouncedValue(search, 250)
  const [collapsedSeries, setCollapsedSeries] = useState({})
  const { data: enabledLanguages = ['en'], isPending: languagesPending } = useQuery({
    queryKey: ['checklists', 'collection-languages'],
    queryFn: getOfficialCollectionLanguages,
  })
  const languageOptions = TCGDEX_LANGUAGES.filter(item => enabledLanguages.includes(item.code))
  const requestedLanguage = normalizeTcgdexLanguage(searchParams.get('lang'), 'en')
  const language = enabledLanguages.includes(requestedLanguage) ? requestedLanguage : (languageOptions[0]?.code || 'en')
  const requestedStatus = searchParams.get('progress')
  const status = ['started', 'complete'].includes(requestedStatus) ? requestedStatus : 'all'
  const sort = searchParams.get('sort') === 'release_asc' ? 'release_asc' : 'release_desc'
  const groupBySeries = searchParams.get('group') === 'series'
  const setFilter = (key, value) => {
    // Text stays responsive while URL navigation runs in a router transition.
    if (key === 'q') return updateFilter('search', value)
    const next = new URLSearchParams(searchParams)
    if (search) next.set('q', search)
    else next.delete('q')
    if (value && !(key === 'progress' && value === 'all')) next.set(key, value)
    else next.delete(key)
    next.set('lang', key === 'lang' ? value : language)
    setSearchParams(next, { replace: key === 'q' })
  }
  const { data = [], isLoading, isError, isFetching } = useQuery({
    queryKey: ['checklists', 'collections', language, deferredSearch, sort, pricePrimaryField, currency, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: ({ signal }) => getOfficialCollections({ lang: language, q: deferredSearch, sort, price_field: pricePrimaryField, include_missing_values: false }, { signal }),
    enabled: !languagesPending,
    staleTime: 30000,
    refetchInterval: 30000,
  })
  const filtered = useMemo(() => {
    const matched = data.filter(item => {
      const checklist = item.checklist
      return (!deferredSearch.trim() || `${item.name} ${item.series || ''}`.toLowerCase().includes(deferredSearch.trim().toLowerCase()))
        && item.lang === language
        && (status === 'all' || (status === 'started' ? checklist?.owned_quantity > 0 : checklist?.required_quantity > 0 && (checklist.collected_quantity ?? checklist.owned_quantity) === checklist.required_quantity))
    })
    return sortCollectionsLikeTcgCollector(matched, sort)
  }, [data, deferredSearch, language, status, sort])

  const seriesGroups = useMemo(() => (
    groupBySeries ? groupCollectionsBySeries(filtered, sort) : []
  ), [filtered, groupBySeries, sort])

  const collapsedCount = useMemo(
    () => seriesGroups.filter(group => Boolean(collapsedSeries[group.name])).length,
    [seriesGroups, collapsedSeries],
  )
  const allCollapsed = seriesGroups.length > 0 && collapsedCount === seriesGroups.length
  const allExpanded = collapsedCount === 0

  const collapseAllSeries = () => {
    setCollapsedSeries(Object.fromEntries(seriesGroups.map(group => [group.name, true])))
  }

  const expandAllSeries = () => {
    setCollapsedSeries({})
  }

  const openCollection = item => {
    const next = new URLSearchParams(searchParams)
    next.set('lang', language)
    navigate(`/collection/${encodeURIComponent(item.id)}?${next}`)
  }

  const toggleSeries = seriesName => {
    setCollapsedSeries(prev => ({ ...prev, [seriesName]: !prev[seriesName] }))
  }

  return <PageContainer size="wide" className="pb-16">
    <ChecklistNav />
    <PageHeader divider title="Collections" />
    <div className="flex flex-wrap gap-3">
      <label className="relative min-w-0 flex-1"><Search size={16} className="absolute left-3 top-3 text-text-muted" /><input className="input w-full pl-10" value={search} onChange={event => setFilter('q', event.target.value)} placeholder="Search official sets" aria-label="Search official sets" /></label>
      <select className="select w-full sm:w-44" aria-label="Collection card language" value={language} disabled={languagesPending} onChange={event => setFilter('lang', event.target.value)}>
        {languageOptions.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
      </select>
      <select className="select w-full sm:w-40" aria-label="Collection progress" value={status} onChange={event => setFilter('progress', event.target.value)}><option value="all">All sets</option><option value="started">Started</option><option value="complete">Complete</option></select>
      <select className="select w-full sm:w-44" aria-label="Collection release order" value={sort} onChange={event => setFilter('sort', event.target.value)}><option value="release_desc">Newest first</option><option value="release_asc">Oldest first</option></select>
      <button
        type="button"
        aria-pressed={groupBySeries}
        onClick={() => setFilter('group', groupBySeries ? '' : 'series')}
        className={`btn-ghost min-h-11 gap-1.5 border px-3 text-xs font-semibold ${groupBySeries ? 'border-brand-red/60 bg-brand-red/15 text-text-primary' : 'border-border text-text-secondary'}`}
      >
        <Layers size={15} aria-hidden="true" />
        <span>Group by series</span>
      </button>
    </div>
    {isFetching && !isLoading && <LoadingIndicator compact label="Updating collection totals" />}
    {isError && <p role="alert" className="text-brand-red">Could not load official Collections.</p>}
    {languagesPending || isLoading ? <LoadingIndicator label="Loading Collections" /> : groupBySeries ? (
      <div className="space-y-4" data-testid="collections-series-groups">
        {seriesGroups.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
            <span>{seriesGroups.length} {seriesGroups.length === 1 ? 'series' : 'series'} · {filtered.length} {filtered.length === 1 ? 'set' : 'sets'}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="btn-ghost min-h-9 gap-1.5 border border-border px-2.5 py-1 text-xs font-semibold text-text-secondary disabled:opacity-45"
                disabled={allExpanded}
                onClick={expandAllSeries}
              >
                <ChevronsUpDown size={14} aria-hidden="true" />
                <span>Expand all</span>
              </button>
              <button
                type="button"
                className="btn-ghost min-h-9 gap-1.5 border border-border px-2.5 py-1 text-xs font-semibold text-text-secondary disabled:opacity-45"
                disabled={allCollapsed}
                onClick={collapseAllSeries}
              >
                <ChevronsDownUp size={14} aria-hidden="true" />
                <span>Collapse all</span>
              </button>
            </div>
          </div>
        )}
        {seriesGroups.map(group => {
          const isCollapsed = Boolean(collapsedSeries[group.name])
          return (
            <section key={group.name} className="space-y-3">
              <button
                type="button"
                aria-expanded={!isCollapsed}
                onClick={() => toggleSeries(group.name)}
                className="flex w-full items-center justify-between gap-3 rounded-xl border border-border bg-bg-card/70 px-3.5 py-2.5 text-left transition-colors hover:border-text-muted/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-red"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {isCollapsed ? <ChevronRight size={16} className="shrink-0 text-text-muted" /> : <ChevronDown size={16} className="shrink-0 text-text-muted" />}
                  <h2 className="truncate text-sm font-bold text-text-primary">{group.name}</h2>
                  <span className="shrink-0 rounded-full border border-border bg-bg-elevated px-2 py-0.5 text-[11px] font-semibold text-text-secondary tabular-nums">
                    {group.items.length} {group.items.length === 1 ? 'set' : 'sets'}
                  </span>
                </div>
                {group.completedSets > 0 && (
                  <span className="shrink-0 text-xs font-semibold text-green tabular-nums">
                    {group.completedSets}/{group.items.length} complete
                  </span>
                )}
              </button>
              {!isCollapsed && (
                <div className="grid auto-rows-fr grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
                  {group.items.map(item => <CollectionTile key={item.id} item={item} onOpen={() => openCollection(item)} />)}
                </div>
              )}
            </section>
          )
        })}
      </div>
    ) : (
      <div data-testid="collections-grid" className="grid auto-rows-fr grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
        {filtered.map(item => <CollectionTile key={item.id} item={item} onOpen={() => openCollection(item)} />)}
      </div>
    )}
    {!languagesPending && !isLoading && !isError && !filtered.length && <p className="py-10 text-center text-text-muted">No matching official sets.</p>}
  </PageContainer>
}

import LoadingImage from '../ui/LoadingImage'
import LoadingIndicator from '../ui/LoadingIndicator'
import PageContainer from '../ui/PageContainer'
import PageHeader from '../ui/PageHeader'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { getOfficialCollectionLanguages, getOfficialCollections } from '../../api/client'
import { useSettings } from '../../contexts/SettingsContext'
import { resolveSetImageUrl } from '../../utils/imageUrl'
import { TCGDEX_LANGUAGES, normalizeTcgdexLanguage } from '../../utils/tcgdexLanguages'
import ChecklistNav from './ChecklistNav'
import PriceValue from '../PriceValue'
import SetReleaseDate from '../SetReleaseDate'
import CollectionProgress from './CollectionProgress'
import CollectionValueBadge from './CollectionValueBadge'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { useDynamicFilterUrlState } from '../../hooks/useDynamicFilterUrlState'

const SEARCH_FILTER = { search: { param: 'q', default: '' } }

export default function CollectionsOverview() {
  const navigate = useNavigate()
  const { filters, updateFilter, searchParams, setSearchParams } = useDynamicFilterUrlState(SEARCH_FILTER)
  const { pricePrimaryField, currency, settings } = useSettings()
  const search = filters.search
  const deferredSearch = useDebouncedValue(search, 250)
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
  const filtered = data.filter(item => {
    const checklist = item.checklist
    return (!deferredSearch.trim() || `${item.name} ${item.series || ''}`.toLowerCase().includes(deferredSearch.trim().toLowerCase()))
      && item.lang === language
      && (status === 'all' || (status === 'started' ? checklist?.owned_quantity > 0 : checklist?.required_quantity > 0 && (checklist.collected_quantity ?? checklist.owned_quantity) === checklist.required_quantity))
  })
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
    </div>
    {isFetching && !isLoading && <LoadingIndicator compact label="Updating collection totals" />}
    {isError && <p role="alert" className="text-brand-red">Could not load official Collections.</p>}
    {languagesPending || isLoading ? <LoadingIndicator label="Loading Collections" /> : <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {filtered.map(item => <article key={item.id} className="min-w-0 rounded-2xl border border-border bg-bg-card p-4 transition-colors hover:border-yellow/50">
      <button type="button" className="block w-full text-left" onClick={() => {
        const next = new URLSearchParams(searchParams)
        next.set('lang', language)
        navigate(`/collection/${encodeURIComponent(item.id)}?${next}`)
      }}>
        <LoadingImage src={resolveSetImageUrl(item, 'logo') || '/pokeball.svg'} alt={item.name} loading="lazy" className="h-16 w-full object-contain" />
        <h2 className="mt-3 break-words text-sm font-bold">{item.name}</h2>
        <p className="mt-1 text-xs text-text-muted">{item.series} · {item.lang?.toUpperCase()}</p>
        <SetReleaseDate releaseDate={item.release_date} className="mt-1" />
        <p className="mt-3 text-sm text-text-secondary">{item.checklist ? `${item.checklist.collected_quantity ?? item.checklist.owned_quantity}/${item.checklist.required_quantity} variants collected · ${item.checklist.owned_quantity} owned copies` : `${item.total || 0} cards`}</p>
        <p className="mt-2"><PriceValue className="card-price-highlight" amount={item.checklist?.owned_value || 0} quote={item.checklist?.owned_value_quote} currency={item.checklist?.currency} /></p>
      </button>
      <CollectionValueBadge setId={item.id} />
      <CollectionProgress name={item.name} ownedQuantity={item.checklist?.collected_quantity ?? item.checklist?.owned_quantity ?? 0}
        requiredQuantity={item.checklist?.required_quantity ?? item.total ?? 0} className="mt-3" />
      </article>)}
    </div>}
    {!languagesPending && !isLoading && !isError && !filtered.length && <p className="py-10 text-center text-text-muted">No matching official sets.</p>}
  </PageContainer>
}

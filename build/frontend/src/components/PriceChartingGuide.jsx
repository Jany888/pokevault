import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Link2, RefreshCw } from 'lucide-react'
import toast from 'react-hot-toast'
import { getApiErrorMessage, getPriceChartingGuide, mapPriceChartingProduct, refreshPriceChartingGuide } from '../api/client'
import { useSettings } from '../contexts/SettingsContext'
import { invalidateChecklistState } from '../utils/queryInvalidation'
import PriceValue from './PriceValue'

export default function PriceChartingGuide({ card, initialVariant = '', initialCondition = 'PSA 10' }) {
  const [variant, setVariant] = useState(initialVariant)
  const [condition, setCondition] = useState(initialCondition)
  const [mappingOpen, setMappingOpen] = useState(false)
  const [url, setUrl] = useState('')
  const { currency, settings } = useSettings()
  const queryClient = useQueryClient()
  const { data, isError } = useQuery({ queryKey: ['pricecharting', card.id, variant, currency, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: () => getPriceChartingGuide(card.id, { variant_key: variant || undefined }), refetchInterval: 15000 })
  const variants = Array.isArray(data?.variants) ? data.variants : []
  const prices = Array.isArray(data?.prices) ? data.prices : []
  const selected = prices.find(price => price.value === condition)
  const refreshQueries = async () => {
    await Promise.all([queryClient.invalidateQueries({ queryKey: ['pricecharting'] }), invalidateChecklistState(queryClient), queryClient.invalidateQueries({ queryKey: ['sync-status'] })])
  }
  const refresh = useMutation({ mutationFn: () => refreshPriceChartingGuide(card.id), onSuccess: async () => { toast.success('PriceCharting guide queued'); await refreshQueries() }, onError: error => toast.error(getApiErrorMessage(error)) })
  const map = useMutation({ mutationFn: () => mapPriceChartingProduct(card.id, { variant_key: data?.variant_key || variant, url }),
    onSuccess: async () => { setMappingOpen(false); setUrl(''); await refreshQueries(); toast.success('Product linked; price refresh queued') }, onError: error => toast.error(getApiErrorMessage(error)) })
  return <section aria-label="PriceCharting price guide" className="space-y-3 rounded-xl border border-border bg-bg-card p-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-bold">PriceCharting prices</h3>
      <button type="button" className="btn-ghost p-2" aria-label="Refresh PriceCharting prices" disabled={refresh.isPending} onClick={() => refresh.mutate()}><RefreshCw size={14} /></button>
    </div>
    {variants.length > 0 && <label className="block text-xs text-text-secondary">Price guide variant<select className="select mt-1 w-full" value={data?.variant_key || variant || ''} onChange={event => setVariant(event.target.value)}>
      {variants.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
    </select></label>}
    <label className="block text-xs text-text-secondary">Price condition<select className="select mt-1 w-full" value={condition} onChange={event => setCondition(event.target.value)}>
      {!prices.length && <option value={condition}>{condition}</option>}
      {prices.length > 0 && !selected && <option value={condition}>{condition} (not published)</option>}
      {prices.map(item => <option key={item.value} value={item.value}>{item.label}{item.value.startsWith('Grade ') ? ' · all companies' : ''}</option>)}
    </select></label>
    <PriceValue quote={selected?.quote} className="card-price-highlight" />
    {selected?.quote?.grade_estimate && <p className="text-xs text-yellow">General grade estimate across grading companies.</p>}
    {data?.fetch_error && <p role="status" className="break-words text-xs text-yellow">Price refresh failed: {data.fetch_error}. {selected?.quote ? 'Showing the last saved price.' : 'Use Refresh to retry later.'}</p>}
    {data?.reason && data.reason !== data.fetch_error && <p className="break-words text-xs text-text-muted">{data.reason}</p>}
    {isError && <p role="alert" className="text-xs text-yellow">Could not load the saved price guide. Use Refresh to retry.</p>}
    {!selected?.quote && !data?.fetch_error && !isError && <p className="text-xs text-text-muted">{data?.full ? 'PriceCharting has no published price for this printing and condition.' : 'No verified price is available yet. Guides load in the background; use Refresh to retry.'}</p>}
    <div className="flex flex-wrap gap-2">
      {data?.source_url && <a className="btn-ghost px-2 py-1 text-xs" href={data.source_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> Source guide</a>}
      {variants.length > 0 && <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setMappingOpen(!mappingOpen)}><Link2 size={13} /> Link exact product</button>}
    </div>
    {mappingOpen && <form className="space-y-2" onSubmit={event => { event.preventDefault(); map.mutate() }}>
      <label className="block text-xs text-text-secondary">Exact PriceCharting card URL<input type="url" className="input mt-1 w-full" value={url} onChange={event => setUrl(event.target.value)} required placeholder="https://www.pricecharting.com/game/pokemon-.../..." /></label>
      <p className="text-xs text-text-muted">Match the set, language, card number, and variant before linking.</p>
      <button className="btn-primary text-xs" type="submit" disabled={!url || map.isPending}>Save product link</button>
    </form>}
  </section>
}

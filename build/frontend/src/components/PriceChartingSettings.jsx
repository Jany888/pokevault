import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ExternalLink } from 'lucide-react'
import { getApiErrorMessage, getPriceChartingReviews, getPriceChartingSets, getPriceChartingStatus, mapPriceChartingSet } from '../api/client'
import toast from 'react-hot-toast'
import Modal from './ui/Modal'
import PriceChartingGuide from './PriceChartingGuide'
import Pagination from './ui/Pagination'
import { useSettings } from '../contexts/SettingsContext'
import PriceChartingRawControls from './PriceChartingRawControls'

export default function PriceChartingSettings() {
  const { settings, updateSettings } = useSettings()
  const preference = useMutation({ mutationFn: value => updateSettings({ preferred_price_source: value }), onSuccess: () => queryClient.invalidateQueries(), onError: error => toast.error(error.message) })
  const [page, setPage] = useState(1)
  const [reviewing, setReviewing] = useState(null)
  const [setId, setSetId] = useState('')
  const [sourceUrl, setSourceUrl] = useState('')
  const queryClient = useQueryClient()
  const { data: options } = useQuery({ queryKey: ['pricecharting', 'sets'], queryFn: getPriceChartingSets })
  const sets = Array.isArray(options?.sets) ? options.sets : []
  const saveSet = useMutation({ mutationFn: () => mapPriceChartingSet(setId, sourceUrl), onSuccess: async () => { toast.success('PriceCharting set saved; RAW price refresh queued'); await queryClient.invalidateQueries({ queryKey: ['pricecharting'] }); await queryClient.invalidateQueries({ queryKey: ['sync-status'] }) }, onError: error => toast.error(getApiErrorMessage(error)) })
  const { data } = useQuery({ queryKey: ['pricecharting', 'status'], queryFn: getPriceChartingStatus, refetchInterval: 15000 })
  const { data: reviews } = useQuery({ queryKey: ['pricecharting', 'reviews', page], queryFn: () => getPriceChartingReviews({ page }), refetchInterval: 15000 })
  const items = Array.isArray(reviews?.items) ? reviews.items : []
  const connection = data?.connection
  const connectionMessage = {
    cloudflare_challenge: 'PriceCharting requires Cloudflare browser verification and is blocking automatic requests.',
    access_denied: 'PriceCharting denied automatic access (HTTP 403).',
    rate_limited: 'PriceCharting has rate limited requests (HTTP 429).',
    service_unavailable: 'PriceCharting is temporarily unavailable (HTTP 503).',
  }[connection?.reason] || 'PriceCharting requests are temporarily paused.'
  const pages = Math.max(1, Math.ceil((reviews?.total || 0) / (reviews?.page_size || 20)))
  useEffect(() => { if (reviews && page > pages) setPage(pages) }, [reviews, page, pages])
  const pagination = position => <Pagination page={page} pages={pages} onChange={setPage} disabled={!reviews} label="Graded price review" previousLabel="Previous price review page" nextLabel="Next price review page" position={position} />
  return <section className="space-y-3 rounded-2xl border border-border bg-bg-card p-4 sm:p-5" aria-label="PriceCharting pricing controls">
    <h2 className="text-base font-bold">Card pricing</h2>
    <p className="text-xs text-text-secondary">Regular RAW (ungraded) cards use the preferred available fetched source, with the other source as fallback. Manual prices take priority until restored to fetched pricing. PriceCharting is used for graded cards, including PSA, CGC, ACE, BGS, SGC, and TAG when a price is published. Lower-grade estimates combine companies; the price details explain their scope.</p>
    <label className="block max-w-sm text-xs text-text-secondary">Preferred RAW price source<select className="select mt-1 w-full" value={settings.preferred_price_source || 'pricecharting'} disabled={preference.isPending} onChange={event => preference.mutate(event.target.value)}><option value="pricecharting">PriceCharting, then TCGCollector</option><option value="tcgcollector">TCGCollector, then PriceCharting</option></select></label>
    <PriceChartingRawControls sets={sets} lastRun={data?.raw_refresh} />
    <p className="text-xs text-text-muted">TCGCollector retains its own price schedule. PriceCharting graded guides have a separate schedule for full grade tables and history. Graded prices always require a graded guide or manual value.</p>
    <p className="text-xs text-text-muted">Manual Sync and price refresh also queue PriceCharting RAW matching for ordinary cards, followed by graded guides. Automatic jobs use their separate schedules. Click a price for its history. Cached quotes remain available if fetching fails; unknown prices show a dash.</p>
    {connection?.transport && <div className="space-y-1 rounded-lg border border-border bg-bg-elevated/30 p-3 text-xs text-text-secondary" aria-label="PriceCharting browser helper">
      <p>Browser-profile requests enabled. {connection.browser_helper_configured ? 'FlareSolverr is configured to handle Cloudflare challenges.' : 'FlareSolverr browser fallback is disabled.'}</p>
      {connection.browser_helper_last_result && <p className={connection.browser_helper_last_result === 'solved' ? 'text-green' : connection.browser_helper_last_result === 'failed' ? 'text-yellow' : 'text-text-muted'}>
        {{
          running: 'Browser helper is solving a challenge.',
          solved: 'Last browser challenge was resolved.',
          failed: `Last browser attempt failed${connection.browser_helper_last_reason ? ` (${connection.browser_helper_last_reason})` : ''}. Check the browser helper container logs; automatic requests still respect the provider cooldown.`,
        }[connection.browser_helper_last_result]}
        {connection.browser_helper_last_attempt && <> · {new Date(connection.browser_helper_last_attempt).toLocaleString('en-GB')}</>}
      </p>}
    </div>}
    {connection?.blocked && <div role="status" className="space-y-2 rounded-lg border border-yellow/40 bg-yellow/5 p-3 text-xs text-text-secondary">
      <p className="font-semibold text-yellow">{connectionMessage}</p>
      <p>Saved prices and images remain available. Pending jobs resume automatically after {new Date(connection.retry_at).toLocaleString('en-GB')}. Other sync sources continue.</p>
      {connection.reason === 'cloudflare_challenge' && <p>{connection.browser_helper_configured ? 'The browser helper was unable to complete this challenge. The queued job will try again after the cooldown.' : 'Enable the FlareSolverr helper to attempt browser verification. Changing a card link will not resolve the challenge.'}</p>}
      <Link to="/fetch-logs" className="inline-flex font-semibold text-brand-red">View fetch diagnostics</Link>
    </div>}
    <a href="https://www.tcgcollector.com/" target="_blank" rel="noopener noreferrer" className="mr-3 inline-flex items-center gap-1 text-xs text-brand-red"><ExternalLink size={13} /> TCGCollector RAW prices</a>
    <a href="https://www.pricecharting.com/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-brand-red"><ExternalLink size={13} /> PriceCharting source</a>
    <div className="flex flex-wrap gap-3 text-xs text-text-muted"><span>{data?.counts?.matched || 0} matched variants</span><span>{data?.counts?.review || 0} need price matching</span></div>
    <details className="rounded-lg border border-border p-3"><summary className="cursor-pointer text-xs font-semibold">Match an entire set</summary><form className="mt-3 space-y-3" onSubmit={event => { event.preventDefault(); saveSet.mutate() }}>
      <label className="block text-xs text-text-secondary">Pricing collection<select className="select mt-1 w-full" value={setId} onChange={event => { setSetId(event.target.value); setSourceUrl(sets.find(set => set.id === event.target.value)?.url || '') }}><option value="">Choose a collection</option>{sets.map(set => <option key={set.id} value={set.id}>{set.name} · {set.lang.toUpperCase()}</option>)}</select></label>
      <label className="block text-xs text-text-secondary">PriceCharting pricing set URL<input className="input mt-1 w-full" type="url" value={sourceUrl} onChange={event => setSourceUrl(event.target.value)} required /></label>
      <button className="btn-primary text-xs" disabled={!setId || !sourceUrl || saveSet.isPending}>Save & fetch set prices</button>
    </form></details>
    <h3 className="border-t border-border pt-3 text-sm font-semibold">Review price matches</h3>
    {!items.length && <p className="text-xs text-text-muted">No pending price matches in this view.</p>}
    {pagination('top')}
    {items.map(item => <div key={`${item.card.id}:${item.variant_key}`} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
      <div className="min-w-0 flex-1"><p className="break-words text-xs font-bold">{item.card.name} · #{item.card.number} · {item.card.lang?.toUpperCase()}</p><p className="mt-1 break-words text-xs text-text-secondary">{item.variant}</p><p className="mt-1 break-words text-xs text-text-muted">{item.reason}</p></div>
      <button className="btn-ghost text-xs" onClick={() => setReviewing(item)}>Review price guide</button>
    </div>)}
    {pagination('bottom')}
    {reviewing && <Modal isOpen onClose={() => setReviewing(null)} title={`${reviewing.card.name} price matching`} size="md"><div className="p-4"><PriceChartingGuide card={reviewing.card} initialVariant={reviewing.variant_key} /></div></Modal>}
  </section>
}

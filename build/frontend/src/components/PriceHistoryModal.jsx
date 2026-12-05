import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ExternalLink } from 'lucide-react'
import { getCollectorPriceHistory, getPriceChartingHistory } from '../api/client'
import { useSettings } from '../contexts/SettingsContext'
import Modal from './ui/Modal'
import LoadingIndicator from './ui/LoadingIndicator'

export default function PriceHistoryModal({ quote, onClose }) {
  const { formatCataloguePrice } = useSettings()
  const [range, setRange] = useState('all')
  const collector = quote.price_provider === 'TCGCollector'
  const condition = quote.history_condition || (quote.price_condition === 'RAW (ungraded)' ? 'Ungraded' : quote.price_condition) || 'Ungraded'
  const { data, isPending, isError } = useQuery({
    queryKey: ['price-history', quote.price_provider, quote.history_card_id, quote.source_url, quote.history_variant_key, condition, quote.currency],
    queryFn: () => collector ? getCollectorPriceHistory({ card_id: quote.history_card_id, variant_key: quote.history_variant_key, currency: quote.currency }) : getPriceChartingHistory({ url: quote.source_url, condition, currency: quote.currency, card_id: quote.history_card_id }),
    refetchInterval: query => query.state.data?.pending ? 5000 : false,
    staleTime: 60000,
  })
  const cutoff = range === 'all' ? '' : new Date(Date.now() - Number(range) * 86400000).toISOString().slice(0, 10)
  const points = (Array.isArray(data?.points) ? data.points : []).filter(point => point.date >= cutoff && point.amount != null)
  const dateLabel = (date, includeYear = true) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { ...(includeYear ? { year: 'numeric' } : {}), month: 'short', day: 'numeric' })
  const axisIncludesYear = new Set(points.map(point => point.date.slice(0, 4))).size > 1
  const latestRecorded = (data?.points || []).reduce((latest, point) => point.date > latest ? point.date : latest, '')
  const freshness = data?.freshness
  return <Modal isOpen onClose={onClose} title="Price history" size="lg" mobileSheet={false} overlayClassName="z-[120]">
    <div className="space-y-4 p-4 sm:p-6" onClick={event => event.stopPropagation()}>
      <div>
        <p className="text-sm font-semibold">{data?.title || (collector ? 'TCGCollector' : 'PriceCharting')} · {condition === 'Ungraded' ? 'RAW (ungraded)' : condition}</p>
        <div className="mt-2 flex flex-wrap items-baseline gap-2"><strong className="text-2xl text-green-500">{formatCataloguePrice(quote.amount, quote.currency)}</strong>
          {quote.currency !== 'EUR' && <span className="text-sm text-text-secondary">{quote.eur_quote ? formatCataloguePrice(quote.eur_quote.amount, 'EUR') : 'EUR —'}</span>}</div>
        {quote.fallback_language && <p className="mt-1 text-xs text-amber-500">English price fallback: history belongs to the matching English printing.</p>}
        {(data?.grade_estimate || quote.grade_estimate) && <p className="mt-1 text-xs text-amber-500">General grade estimate across grading companies.</p>}
      </div>
      {freshness && <div aria-label="Price freshness" className={`space-y-1 rounded-lg border p-3 text-xs ${freshness.stale ? 'border-yellow/30 bg-yellow/5' : 'border-border bg-bg-elevated/30'}`}>
        {latestRecorded && <p className="text-text-secondary">Latest recorded price: {dateLabel(latestRecorded)}</p>}
        <p className="text-text-muted">Last successful fetch: {freshness.last_successful_fetch_at ? new Date(freshness.last_successful_fetch_at).toLocaleString('en-GB') : 'Not recorded'}</p>
        {freshness.last_fetch_attempt_at && <p className="text-text-muted">Last fetch attempt: {new Date(freshness.last_fetch_attempt_at).toLocaleString('en-GB')}</p>}
        {freshness.stale && <p role="status" className="font-semibold text-yellow">{freshness.last_successful_fetch_at ? 'Price update overdue. Cached prices remain until a successful fetch.' : 'A successful fetch time has not been recorded.'} The configured interval is {freshness.interval_minutes % 60 === 0 ? `${freshness.interval_minutes / 60} hours` : `${freshness.interval_minutes} minutes`}.</p>}
      </div>}
      <div className="flex gap-2" aria-label="Price history range">{[['30', '1 month'], ['365', '1 year'], ['all', 'All time']].map(([value, label]) => <button key={value} type="button" className={`btn-ghost px-3 py-1.5 text-xs ${range === value ? 'bg-brand-red/10 text-brand-red' : ''}`} aria-pressed={range === value} onClick={() => setRange(value)}>{label}</button>)}</div>
      {isPending ? <LoadingIndicator className="w-full" label="Loading price history" />
        : isError ? <p role="alert" className="py-12 text-center text-sm text-text-muted">Price history could not be loaded. Please try again.</p>
          : points.length ? <>
            <div className="h-64 w-full min-w-0" role="img" aria-label={`${condition} price history graph, ${points.length} observations`}>
              <ResponsiveContainer width="100%" height="100%"><AreaChart data={points} margin={{ top: 10, right: 10, left: 5, bottom: 5 }}>
                <CartesianGrid stroke="var(--color-border)" vertical={false} strokeDasharray="3 3" />
                <XAxis dataKey="date" tickFormatter={date => dateLabel(date, axisIncludesYear)} interval="preserveStartEnd" minTickGap={24} height={40} tick={{ fontSize: 10, fill: 'var(--color-text-muted)' }} />
                <YAxis width={80} domain={['auto', 'auto']} tickFormatter={value => formatCataloguePrice(value, quote.currency)} tick={{ fontSize: 10, fill: 'var(--color-text-muted)' }} />
                <Tooltip content={({ active, payload }) => active && payload?.length ? <div className="rounded-xl border border-border bg-bg-elevated p-3 text-xs shadow-xl">
                  <p>{dateLabel(payload[0].payload.date)}</p><p className="mt-1 font-bold text-green-500">{formatCataloguePrice(payload[0].payload.amount, quote.currency)}</p>
                  {quote.currency !== 'EUR' && <p>{formatCataloguePrice(payload[0].payload.eur_amount, 'EUR')}</p>}
                  <p className="mt-1 text-text-muted">Source: {formatCataloguePrice(payload[0].payload.usd, 'USD')}</p><p className="text-text-muted">{payload[0].payload.origin}</p>
                </div> : null} />
                <Area type="linear" dataKey="amount" stroke="#22c55e" fill="#22c55e" fillOpacity={0.12} strokeWidth={2} dot={points.length === 1} isAnimationActive={false} />
              </AreaChart></ResponsiveContainer>
            </div>
            {points.length === 1 && <p className="text-xs text-text-muted">One observation so far. Future syncs will add points for this exact condition.</p>}
            <details className="text-xs"><summary className="cursor-pointer text-text-secondary">View history values ({points.length})</summary><div className="mt-2 max-h-48 overflow-auto"><table className="w-full text-left"><thead><tr><th>Date</th><th>Price</th>{quote.currency !== 'EUR' && <th>EUR</th>}</tr></thead><tbody>{[...points].reverse().map(point => <tr key={point.date}><td className="py-1">{dateLabel(point.date)}</td><td>{formatCataloguePrice(point.amount, quote.currency)}</td>{quote.currency !== 'EUR' && <td>{formatCataloguePrice(point.eur_amount, 'EUR')}</td>}</tr>)}</tbody></table></div></details>
          </> : <p className="py-12 text-center text-sm text-text-muted">{data?.conversion_unavailable ? 'Currency conversion is currently unavailable for this history.' : `No history available for this condition${range === 'all' ? ' yet.' : ' in this period.'}`}</p>}
      {data?.pending && <p role="status" className="text-xs text-text-muted">The full guide is queued for fetching. Cached observations remain available.</p>}
      <p className="text-xs text-text-muted">{collector ? 'TCGCollector daily prices recorded during sync.' : 'PriceCharting historical USD values and daily prices recorded during sync.'} Converted using current bank rates, rather than historical exchange rates.</p>
      <a className="inline-flex items-center gap-1 text-xs text-brand-red underline" href={quote.source_url} target="_blank" rel="noopener noreferrer">{collector ? 'Open TCGCollector card' : 'Open PriceCharting guide'} <ExternalLink size={12} /></a>
    </div>
  </Modal>
}

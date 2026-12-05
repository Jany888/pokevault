import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import toast from 'react-hot-toast'
import { getApiErrorMessage, getFetchSchedules, getSyncStatus, queueSyncJob } from '../api/client'
import { fetchScheduleJobs } from '../utils/fetchScheduleJobs'
import { ScheduleJob } from './FetchSchedules'
import LoadingIndicator from './ui/LoadingIndicator'
import SearchableSelect from './ui/SearchableSelect'

export default function PriceChartingRawControls({ sets, lastRun }) {
  const [setId, setSetId] = useState('')
  const client = useQueryClient()
  const status = useQuery({ queryKey: ['sync-status'], queryFn: () => getSyncStatus().then(response => response.data), refetchInterval: 3000 })
  const schedules = useQuery({ queryKey: ['fetch-schedules'], queryFn: getFetchSchedules, refetchInterval: 30000 })
  const schedule = schedules.data?.schedules?.find(row => row.id === 'pricecharting_raw')
  const jobs = fetchScheduleJobs('pricecharting_raw', status.data?.jobs)
  const run = useMutation({ mutationFn: () => queueSyncJob({ kind: 'pricecharting_raw', set_id: setId || null }),
    onSuccess: async () => {
      toast.success('PriceCharting RAW matching and refresh queued')
      await Promise.all([client.invalidateQueries({ queryKey: ['sync-status'] }), client.invalidateQueries({ queryKey: ['pricecharting'] })])
    }, onError: error => toast.error(getApiErrorMessage(error)) })
  return <section aria-label="PriceCharting RAW refresh" className="space-y-3 rounded-xl border border-border bg-bg-elevated/30 p-3">
    <h3 className="text-sm font-semibold">Match &amp; refresh RAW prices</h3>
    <p className="text-xs text-text-secondary">Fetch RAW prices for an English or Japanese collection, or the entire enabled catalogue. Cards without a previous match are included. Missing or uncertain matches keep their fallback price.</p>
    <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
      <SearchableSelect label="RAW price collection scope" value={setId} onChange={setSetId} options={[{ value: '', label: 'All enabled English and Japanese collections' }, ...sets.map(set => ({ value: set.id, label: `${set.name} (${set.lang.toUpperCase()})` }))]} />
      <button type="button" className="btn-primary min-h-11" disabled={run.isPending || jobs.length > 0} onClick={() => run.mutate()}>{run.isPending ? <LoadingIndicator compact label="Queuing PriceCharting RAW refresh" /> : <RefreshCw size={16} />} Match &amp; refresh RAW prices</button>
    </div>
    <p className="text-xs text-text-muted">Schedule: Settings → Schedules → PriceCharting RAW prices. Runs daily by default across enabled English/Japanese collections. The scope above applies to manual refresh.</p>
    {schedule && <p className="text-xs text-text-secondary">{schedule.enabled ? `Every ${schedule.interval_minutes / 60} hours${schedule.next_run_at ? ` · Next run: ${new Date(schedule.next_run_at).toLocaleString('en-GB')}` : ''}` : 'Automatic RAW refresh is off. Manual refresh remains available.'}</p>}
    {lastRun?.completed_at && <p className="text-xs text-text-muted">Last completed refresh: {new Date(lastRun.completed_at).toLocaleString('en-GB')} · {lastRun.cards_checked} cards checked · {lastRun.cards_priced} cards priced{lastRun.set_id ? ' · selected collection' : ''}.</p>}
    {status.isError && <p role="alert" className="text-xs text-brand-red">Could not load current job status.</p>}
    {jobs.length > 0 ? <ul className="space-y-2">{jobs.map(item => <ScheduleJob key={item.job.id} item={item} label="PriceCharting RAW prices" />)}</ul> : <p className="text-xs text-text-muted">No RAW price job running or queued.</p>}
  </section>
}

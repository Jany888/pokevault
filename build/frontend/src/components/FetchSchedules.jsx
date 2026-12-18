import PokeBallLoader from './PokeBallLoader'
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock3, Play, Save, X } from 'lucide-react'
import toast from 'react-hot-toast'
import { cancelSyncJob, getApiErrorMessage, getFetchSchedules, getSyncStatus, runFetchSchedule, saveFetchSchedule } from '../api/client'
import { fetchScheduleJobs } from '../utils/fetchScheduleJobs'
import Checkbox from './ui/Checkbox'

function splitInterval(minutes) {
  if (minutes % 1440 === 0) return { unit: 'days', amount: minutes / 1440 }
  if (minutes % 60 === 0) return { unit: 'hours', amount: minutes / 60 }
  return { unit: 'minutes', amount: minutes }
}

const scheduleInterval = schedule => schedule.unit ? { unit: schedule.unit, amount: schedule.amount } : splitInterval(schedule.interval_minutes)

export function ScheduleJob({ item, label }) {
  const queryClient = useQueryClient()
  const { job, phase, retryAt } = item
  const cancel = useMutation({
    mutationFn: () => cancelSyncJob(job.id),
    onMutate: () => queryClient.cancelQueries({ queryKey: ['sync-status'] }),
    onSuccess: async response => {
      const stopping = response.data.status === 'cancelling'
      queryClient.setQueryData(['sync-status'], previous => previous?.jobs ? { ...previous, jobs: { ...previous.jobs,
        active: previous.jobs.active?.id === job.id && stopping ? { ...previous.jobs.active, cancel_requested: true } : previous.jobs.active,
        queue: previous.jobs.queue?.filter(queued => queued.id !== job.id),
      } } : previous)
      toast.success(stopping ? 'Stopping after the current request' : 'Queued job cancelled')
      await queryClient.invalidateQueries({ queryKey: ['sync-status'] })
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const current = Math.max(0, Number(job.current) || 0)
  const total = Math.max(0, Number(job.total) || 0)
  const stopping = phase === 'stopping'
  const busy = stopping || cancel.isPending
  const status = cancel.isPending ? 'Cancelling…' : stopping ? 'Stopping…' : { running: 'Running', queued: 'Queued', waiting: 'Waiting to retry' }[phase]
  return <li className={`min-w-0 space-y-2 rounded-lg border p-3 ${phase === 'running' ? 'border-green/30 bg-green/5' : 'border-border bg-bg-elevated/40'}`}>
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <p role="status" className={`inline-flex items-center gap-2 text-xs font-bold ${phase === 'running' && !busy ? 'text-green' : 'text-yellow'}`}>
        {phase === 'running' || busy ? <PokeBallLoader size={20} decorative /> : <Clock3 size={14} className="shrink-0" />}{status}
      </p>
      <button type="button" className="btn-ghost min-h-11 text-xs text-brand-red" aria-label={`Cancel ${label} ${phase === 'running' || phase === 'stopping' ? 'running' : 'queued'} job`}
        disabled={busy} onClick={() => cancel.mutate()}><X size={15} className="shrink-0" />{cancel.isPending ? 'Cancelling…' : stopping ? 'Stopping…' : 'Cancel job'}</button>
    </div>
    <p className="break-words text-xs text-text-secondary">{phase === 'stopping' ? 'Stopping after the current request finishes. Completed updates are kept.' : job.message || (phase === 'running' ? 'Fetching data…' : phase === 'waiting' ? 'Waiting for the source cooldown to end.' : 'Waiting for its turn in the shared queue.')}</p>
    <p className="text-[11px] text-text-muted">{job.automatic ? 'Automatic' : 'Manual'} · {job.kind === 'shop_offers' ? (job.shop_id ? `Selected shop${job.mode === 'check_new' ? ' · Check new' : ''}` : 'All active shops') : job.set_id ? 'Selected collection' : job.card_ids?.length ? 'Selected cards' : 'All enabled collections'}{job.lang ? ` · ${String(job.lang).toUpperCase()}` : ''}</p>
    {(current > 0 || total > 0) && <p className="text-xs text-text-secondary">{current.toLocaleString()}{total ? ` / ${total.toLocaleString()}` : ''} processed</p>}
    {total > 0 && <div role="progressbar" aria-label={`${label} job progress`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(current, total)} className="h-1.5 overflow-hidden rounded-full bg-bg-card">
      <div className={`h-full transition-all ${phase === 'running' ? 'bg-green' : 'bg-yellow'}`} style={{ width: `${Math.min(100, current / total * 100)}%` }} />
    </div>}
    {retryAt && phase !== 'stopping' && <p className="break-words text-xs text-yellow">Retry after {new Date(retryAt * 1000).toLocaleString('en-GB')}</p>}
  </li>
}

function Schedule({ schedule, jobs, statusAvailable, statusLoading }) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState(() => ({ ...scheduleInterval(schedule), enabled: schedule.enabled }))
  useEffect(() => setForm({ ...scheduleInterval(schedule), enabled: schedule.enabled }), [schedule.interval_minutes, schedule.enabled, schedule.unit, schedule.amount])
  const original = scheduleInterval(schedule)
  const dirty = original.unit !== form.unit || original.amount !== form.amount || schedule.enabled !== form.enabled
  const maximum = form.unit === 'days' ? 30 : form.unit === 'hours' ? 24 : 59
  const amounts = Array.from({ length: maximum }, (_, index) => index + 1)
  if (!amounts.includes(form.amount)) amounts.push(form.amount)
  const save = useMutation({
    mutationFn: () => saveFetchSchedule(schedule.id, form),
    onSuccess: data => {
      queryClient.setQueryData(['fetch-schedules'], data)
      queryClient.invalidateQueries({ queryKey: ['sync-coverage'] })
      queryClient.invalidateQueries({ queryKey: ['sync-status'] })
      toast.success(`${schedule.label} schedule saved`)
    }, onError: error => toast.error(getApiErrorMessage(error)),
  })
  const run = useMutation({
    mutationFn: () => runFetchSchedule(schedule.id),
    onSuccess: async data => {
      toast.success(data.status === 'empty' ? data.message : data.deduplicated ? 'This job is already queued' : `${schedule.label} queued`)
      await queryClient.invalidateQueries({ queryKey: ['sync-status'] })
    }, onError: error => toast.error(getApiErrorMessage(error)),
  })
  return <article aria-label={`${schedule.label} schedule`} className="min-w-0 space-y-3 rounded-xl border border-border bg-bg-card p-4">
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1"><h3 className="text-sm font-bold">{schedule.label}</h3><p className="mt-1 text-xs text-text-secondary">{schedule.description}</p></div>
      <label className="flex min-h-11 items-center gap-2 text-xs"><Checkbox aria-label={`Automatically run ${schedule.label}`} checked={form.enabled} disabled={save.isPending} onChange={event => setForm({ ...form, enabled: event.target.checked })} />Automatic</label>
    </div>
    <div className="grid min-w-0 grid-cols-2 items-end gap-3 sm:flex sm:flex-wrap">
      <label className="min-w-0 text-xs text-text-muted sm:w-24">Every<select className="select mt-1 min-h-11 w-full" aria-label={`${schedule.label} interval amount`} value={form.amount} disabled={save.isPending} onChange={event => setForm({ ...form, amount: Number(event.target.value) })}>
        {amounts.map(number => <option key={number} value={number}>{number}</option>)}
      </select></label>
      <label className="min-w-0 text-xs text-text-muted sm:w-40">Unit<select className="select mt-1 min-h-11 w-full" aria-label={`${schedule.label} interval unit`} value={form.unit} disabled={save.isPending}
        onChange={event => setForm({ ...form, unit: event.target.value, amount: Math.min(form.amount, event.target.value === 'days' ? 30 : 24) })}>
        <option value="hours">Hours</option><option value="days">Days</option>
        {schedule.interval_minutes % 60 !== 0 && <option value="minutes">Minutes (existing)</option>}
      </select></label>
      <button type="button" className="btn-primary min-h-11" disabled={!dirty || save.isPending} onClick={() => save.mutate()}><Save size={16} className="shrink-0" />Save</button>
      <button type="button" className="btn-secondary min-h-11" disabled={run.isPending || save.isPending || jobs.length > 0} onClick={() => run.mutate()}><Play size={16} className="shrink-0" />{run.isPending ? 'Queuing…' : 'Run now'}</button>
    </div>
    <div role="region" aria-label={`${schedule.label} jobs`}>
      {jobs.length ? <ul className="space-y-2">{jobs.map(item => <ScheduleJob key={item.job.id} item={item} label={schedule.label} />)}</ul>
        : <p className="text-xs text-text-muted">{statusLoading ? 'Checking current jobs…' : statusAvailable ? 'No job running or queued.' : 'Job status is unavailable.'}</p>}
    </div>
    {schedule.last_triggered_at && <p className="text-xs text-text-muted">Last automatic schedule check: {new Date(schedule.last_triggered_at).toLocaleString('en-GB')}{schedule.last_trigger_result === 'queued' ? ' · Job queued' : schedule.last_trigger_result === 'empty' ? ' · No cards needed this job' : ''}. This does not confirm a successful provider update.</p>}
    <p className="flex items-start gap-2 text-xs text-text-muted"><Clock3 size={14} className="mt-0.5 shrink-0" /><span>{schedule.enabled
      ? schedule.next_run_at ? `Next scheduled run: ${new Date(schedule.next_run_at).toLocaleString('en-GB')}` : 'Next run will appear when the scheduler starts.'
      : 'Automatic runs are off. Run now is still available.'}{dirty ? ' Unsaved changes.' : ''}</span></p>
  </article>
}

export default function FetchSchedules() {
  const { data, isLoading, isError } = useQuery({ queryKey: ['fetch-schedules'], queryFn: getFetchSchedules, refetchInterval: 30000 })
  const status = useQuery({ queryKey: ['sync-status'], queryFn: () => getSyncStatus().then(response => response.data),
    refetchInterval: query => query.state.data?.jobs?.active || query.state.data?.jobs?.queue?.length ? 3000 : 15000 })
  return <section aria-label="Background fetch schedules" className="space-y-4">
    <div><h2 className="text-lg font-bold">Background fetch schedules</h2><p className="mt-2 text-sm text-text-secondary">Choose 1–24 hours or 1–30 days for each source. Existing minute-based intervals are preserved. Save applies future timing; Run now queues that job immediately without changing its schedule.</p></div>
    <p className="text-xs text-text-muted">Jobs share a queue, combine duplicate requests, and respect website cooldowns. New card images can download when new image links arrive; existing images and complete card details are kept. Missing details, images or guides may also be fetched when you request them.</p>
    <p className="text-xs text-text-muted">Schedule deadlines survive restarts. An overdue job is queued once after startup. Price history adds a new observation only after prices are fetched successfully; opening a price shows its latest successful fetch and any overdue warning.</p>
    <p className="text-xs text-text-muted">Current jobs include manual and automatic runs. Cancel stops only that run after its current request finishes; completed updates are kept. Future automatic runs keep their saved schedule.</p>
    {status.isError && <p role="alert" className="text-xs text-brand-red">Could not refresh job status. Any job details shown are the last known state.</p>}
    {isLoading && <p className="text-sm text-text-muted">Loading schedules…</p>}
    {isError && <p role="alert" className="text-sm text-brand-red">Could not load fetching schedules.</p>}
    {data?.schedules?.map(schedule => <Schedule key={schedule.id} schedule={schedule} jobs={fetchScheduleJobs(schedule.id, status.data?.jobs)} statusAvailable={Boolean(status.data?.jobs)} statusLoading={status.isPending} />)}
    <p className="text-xs text-text-muted">Queue recovery checks run every five minutes; scanner recovery is paused when disabled. Expired data/file cleanup runs hourly. Exchange rates retain their one-hour on-demand cache. Pokémon artwork is cached on demand.</p>
  </section>
}

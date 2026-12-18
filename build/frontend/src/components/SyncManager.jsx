import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Clock3, Download, RefreshCw, X } from 'lucide-react'
import toast from 'react-hot-toast'
import { cancelSyncJob, getApiErrorMessage, getSyncCoverage, getSyncStatus, queueSyncJob, saveSyncPolicy } from '../api/client'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import Checkbox from './ui/Checkbox'
import LoadingIndicator from './ui/LoadingIndicator'

const GROUPS = [['metadata', 'Card details & Pokédex'], ['images', 'Catalogue image links'], ['variants', 'Official variants']]
const kindLabel = { catalogue: 'Sets & card lists', discovery: 'New and upcoming sets', prices: 'TCGCollector prices', pricecharting_raw: 'PriceCharting RAW prices', metadata: 'Card data', catalogue_images: 'Download images to disk', variant_artwork: 'Variant images', pricecharting_details: 'PriceCharting graded guides', shop_offers: 'External shop offers' }
const statusLabel = { complete: 'Complete', complete_with_errors: 'Finished with unavailable data', error: 'Failed', waiting: 'Waiting to retry', cancelled: 'Cancelled', queued: 'Queued', running: 'Running' }

export default function SyncManager() {
  const [setId, setSetId] = useState('')
  const [kind, setKind] = useState('metadata')
  const [groups, setGroups] = useState(['metadata', 'images', 'variants'])
  const [replace, setReplace] = useState(false)
  const [policyOverride, setPolicyOverride] = useState(null)
  const queryClient = useQueryClient()
  const confirm = useConfirmDialog()
  const { data: status } = useQuery({ queryKey: ['sync-status'], queryFn: () => getSyncStatus().then(result => result.data), refetchInterval: 3000 })
  const { data: rawOverview, isError: coverageError } = useQuery({ queryKey: ['sync-coverage', setId], queryFn: () => getSyncCoverage({ set_id: setId || undefined }).then(result => result.data), refetchInterval: 15000 })
  const overview = rawOverview?.groups && Number.isFinite(rawOverview.cards) ? rawOverview : null
  const jobs = status?.jobs
  const active = jobs?.active
  const paused = jobs?.paused_until > Date.now() / 1000
  const refresh = async () => { await queryClient.invalidateQueries({ queryKey: ['sync-status'] }); await queryClient.invalidateQueries({ queryKey: ['sync-coverage'] }); await queryClient.invalidateQueries({ queryKey: ['fetch-schedules'] }) }
  const submit = useMutation({ mutationFn: () => queueSyncJob({ kind, set_id: setId || null, groups, replace }),
    onSuccess: async () => { toast.success('Sync job queued'); await refresh() }, onError: error => toast.error(getApiErrorMessage(error)) })
  const cancel = useMutation({ mutationFn: cancelSyncJob, onSuccess: refresh, onError: error => toast.error(getApiErrorMessage(error)) })
  const policy = useMutation({ mutationFn: saveSyncPolicy,
    onSuccess: async () => { await refresh(); setPolicyOverride(null) },
    onError: error => { setPolicyOverride(null); toast.error(getApiErrorMessage(error)) } })
  const currentPolicy = policyOverride || overview?.policy || { automatic_metadata: true, discover_sets: true }
  const scopeName = setId ? overview?.sets?.find(set => set.id === setId)?.name || 'selected collection' : 'all enabled card languages'
  const run = async () => {
    if (replace && !await confirm({ title: 'Replace downloaded catalogue data?',
      message: `Refetch ${kind === 'metadata' ? groups.map(group => GROUPS.find(([key]) => key === group)?.[1]).join(', ') : kindLabel[kind]} for ${scopeName}? This can take time. Owned quantities, Binders, Decks, preferred cards, and your uploaded images are preserved.`,
      confirmLabel: 'Refetch & replace', destructive: false })) return
    submit.mutate()
  }
  return <section className="space-y-4 rounded-2xl border border-border bg-bg-card p-4 sm:p-5" aria-label="Catalogue sync controls">
    <div><h2 className="text-base font-bold">Download progress & controls</h2>
      <p className="mt-1 text-xs text-text-secondary">Completed card data stays cached. Routine updates check prices; missing card data fills in the background. Upcoming sets are checked automatically for new cards.</p></div>
    <label className="block text-xs text-text-secondary">Collection scope
      <select className="select mt-1 w-full" aria-label="Sync collection scope" value={setId} onChange={event => setSetId(event.target.value)}>
        <option value="">Entire catalogue · all enabled card languages</option>
        {overview?.sets?.map(set => <option key={set.id} value={set.id}>{set.name} · {set.lang.toUpperCase()}{!set.expected_cards ? ' · awaiting cards' : ''}</option>)}
      </select>
    </label>
    {coverageError && <p role="alert" className="text-xs text-brand-red">Could not load download coverage.</p>}
    {overview && <>
      <p className="text-xs text-text-secondary">{overview.cards.toLocaleString()} downloaded cards · {overview.upcoming_empty_sets} sets awaiting cards</p>
      <dl className="grid gap-3 sm:grid-cols-3" aria-label="Downloaded card data">
        {GROUPS.map(([group, label]) => {
          const count = overview.groups?.[group]
          const percent = overview.cards ? Math.round((count?.complete || 0) / overview.cards * 100) : 0
          return <div key={group} className="min-w-0 rounded-xl border border-border p-3"><dt className="text-xs font-semibold">{label}</dt>
            <dd className="mt-1 text-sm font-bold text-green">{count?.complete || 0} / {overview.cards} · {percent}%</dd>
            <div role="progressbar" aria-label={`${label} downloaded`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-2 h-1.5 overflow-hidden rounded-full bg-bg-elevated"><div className="h-full bg-green" style={{ width: `${percent}%` }} /></div>
            <p className="mt-1 text-[10px] text-text-muted">{count?.pending ?? count?.missing ?? 0} awaiting check{count?.unavailable ? ` \u00b7 ${count.unavailable} checked, unavailable upstream` : ''}</p></div>
        })}
      </dl>
      <p className="text-xs text-text-muted">Prices checked: {overview.prices_checked || 0} cards. {overview.last_price_update ? `Last price received: ${new Date(overview.last_price_update.endsWith('Z') ? overview.last_price_update : `${overview.last_price_update}Z`).toLocaleString()}.` : 'No price update recorded yet.'}</p>
      <div className="flex flex-wrap gap-x-6 gap-y-3 border-y border-border py-3">
        {[['automatic_metadata', 'Fill missing card data automatically'], ['discover_sets', 'Check new and upcoming sets automatically']].map(([key, label]) => <label key={key} className="flex cursor-pointer items-center gap-2 text-xs">
          <Checkbox aria-label={label} checked={currentPolicy[key] !== false} disabled={policy.isPending}
            onChange={event => { const next = { ...currentPolicy, [key]: event.target.checked }; setPolicyOverride(next); policy.mutate(next) }} />{label}
        </label>)}
      </div>
    </>}
    <div role="status" className="rounded-xl border border-border bg-bg-elevated p-3 text-xs">
      {paused ? <p className="flex gap-2 text-yellow"><Clock3 size={16} /> Requests paused after a connection failure. Retry after {new Date(jobs.paused_until * 1000).toLocaleTimeString()}. Cached cards remain available.</p>
        : active ? <>
          <div className="flex items-center justify-between gap-2"><span className="flex min-w-0 items-center gap-2 font-bold"><LoadingIndicator compact label="Sync running" />{kindLabel[active.kind] || 'Sync'}</span>
            <button type="button" className="btn-ghost p-1" aria-label="Cancel current sync job" disabled={cancel.isPending || active.cancel_requested} onClick={() => cancel.mutate(active.id)}><X size={16} /></button></div>
          <p className="mt-1 break-words">{active.cancel_requested ? 'Stopping after the current request…' : active.message || 'Starting…'}</p>
          <p className="mt-1 text-text-muted">{active.current || 0}{active.total ? ` / ${active.total}` : ''} {Array.isArray(active.set_ids) ? 'collections complete' : 'processed'}{active.failed ? ` · ${active.failed} failed` : ''}</p>
          {active.kind === 'variant_artwork' && <p className="mt-1 text-text-muted">{active.downloaded || 0} images downloaded · {active.reviewed || 0} need review</p>}
          {active.kind === 'catalogue_images' && <p className="mt-1 text-text-muted">{active.downloaded || 0} downloaded · {active.cached || 0} already on disk · {active.copied || 0} copied from database · {active.failed || 0} unavailable</p>}
          {active.total > 0 && <div role="progressbar" aria-label="Current sync progress" aria-valuemin={0} aria-valuemax={active.total} aria-valuenow={Math.min(active.current || 0, active.total)} className="mt-2 h-1.5 overflow-hidden rounded-full bg-bg-card">
            <div className="h-full bg-brand-red transition-all" style={{ width: `${Math.min(100, (active.current || 0) / active.total * 100)}%` }} />
          </div>}
        </> : <p className="flex items-center gap-2"><CheckCircle2 size={16} className="text-green" />{jobs?.queue?.length ? 'Waiting for the next job' : 'No sync job running'}</p>}
      {jobs?.queue?.length > 0 && <ul className="mt-3 space-y-2 border-t border-border pt-2" aria-label="Queued sync jobs">{jobs.queue.map(job => <li key={job.id} className="flex min-w-0 items-center justify-between gap-2"><span className="min-w-0 break-words">{kindLabel[job.kind] || 'Sync'}{job.replace ? ' · refetch' : ' · fill/update'}{job.current ? ` · ${job.current} processed` : ''}{job.not_before && <span className="mt-1 block text-yellow">Waiting to retry after {new Date(job.not_before * 1000).toLocaleString('en-GB')}{job.message && <span className="mt-1 block text-text-muted">{job.message}</span>}</span>}</span>
        <button type="button" className="btn-ghost p-1" aria-label={`Cancel queued ${kindLabel[job.kind] || 'sync'}`} disabled={cancel.isPending} onClick={() => cancel.mutate(job.id)}><X size={14} /></button></li>)}</ul>}
      {jobs?.last && <p className="mt-2 text-text-muted">Last job: {kindLabel[jobs.last.kind] || 'Sync'} · {statusLabel[jobs.last.status] || jobs.last.status}{jobs.last.failed ? ` · ${jobs.last.failed} failed` : ''}{jobs.last.error ? ` · ${jobs.last.error}` : ''}</p>}
    </div>
    <div className="flex flex-wrap items-end gap-3">
      <label className="min-w-0 flex-1 text-xs text-text-secondary">Fetch
        <select className="select mt-1 w-full" aria-label="Sync data type" value={kind} onChange={event => setKind(event.target.value)}>
          <option value="metadata">Selected card data</option><option value="catalogue">Sets & card lists</option><option value="prices">TCGCollector prices</option><option value="pricecharting_raw">PriceCharting RAW prices</option><option value="catalogue_images">Download images to disk</option>
        </select></label>
      <label className="min-w-0 flex-1 text-xs text-text-secondary">Mode
        <select className="select mt-1 w-full" aria-label="Sync fetch mode" value={replace ? 'replace' : 'missing'} onChange={event => setReplace(event.target.value === 'replace')}>
          <option value="missing">{kind === 'prices' ? 'Update due prices' : 'Fill missing data'}</option><option value="replace">Refetch & replace downloaded data</option>
        </select></label>
    </div>
    {kind === 'metadata' && <div className="flex flex-wrap gap-4">{GROUPS.map(([key, label]) => <label key={key} className="flex cursor-pointer items-center gap-2 text-xs">
      <Checkbox aria-label={`Fetch ${label}`} checked={groups.includes(key)} onChange={event => setGroups(previous => event.target.checked ? [...previous, key] : previous.filter(group => group !== key))} />{label}
    </label>)}</div>}
    <button type="button" className="btn-primary w-full sm:w-auto" disabled={submit.isPending || (kind === 'metadata' && !groups.length)} onClick={run}><Download size={16} />{submit.isPending ? 'Queuing…' : replace ? 'Refetch selected data' : 'Fetch / update selected data'}</button>
    <p className="text-[11px] text-text-muted">Catalogue sync also downloads thumbnails and full card images to persistent local storage. Image downloads can be resumed or run separately here. Your own photos and corrected images are preserved. Automatic jobs skip complete data and successfully checked fields that the source does not provide. Choose a collection and Refetch & replace to check those fields again. Card files are stored in data/card-images (hashed .img blobs and JSON entries).</p>
  </section>
}

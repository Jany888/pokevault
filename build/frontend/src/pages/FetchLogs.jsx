import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Download, RefreshCw, Search, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { clearFetchLogs, downloadFetchLogs, downloadDebugLog, getApiErrorMessage, getFetchLogs } from '../api/client'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import LoadingIndicator from '../components/ui/LoadingIndicator'
import PageContainer from '../components/ui/PageContainer'
import PageHeader from '../components/ui/PageHeader'

const failureReasons = {
  cloudflare_challenge: 'Cloudflare browser verification blocked this request. If configured, the browser helper attempts verification; failed jobs wait for the provider cooldown.',
  access_denied: 'The source denied access (HTTP 403).',
  rate_limited: 'The source rate limited requests. Automatic fetching waits before retrying.',
  service_unavailable: 'The source is temporarily unavailable.',
}

export default function FetchLogs() {
  const queryClient = useQueryClient()
  const confirmDialog = useConfirmDialog()
  const [status, setStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [downloading, setDownloading] = useState(false)
  const { data, isLoading, isFetching, isError, refetch } = useQuery({
    queryKey: ['fetch-logs', status],
    queryFn: () => getFetchLogs({ limit: 200, status: status === 'all' || status === 'network' ? undefined : Number(status) }),
  })
  const clearMutation = useMutation({
    mutationFn: clearFetchLogs,
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['fetch-logs'] }) },
    onError: error => toast.error(getApiErrorMessage(error, 'Could not clear fetch logs')),
  })
  const events = (data?.events || []).filter(event => {
    const text = `${event.id} ${event.source} ${event.url} ${event.error_type} ${event.request_id || ''} ${failureReasons[event.failure_reason] || ''}`.toLowerCase()
    return (status !== 'network' || event.status == null) && text.includes(search.trim().toLowerCase())
  })
  const download = async () => {
    setDownloading(true)
    try { await downloadFetchLogs() } catch (error) { toast.error(getApiErrorMessage(error, 'Could not download fetch logs')) }
    finally { setDownloading(false) }
  }

  return <PageContainer size="default" className="pb-16">
    <PageHeader
      divider
      title="Fetch Logs"
      actions={(
        <>
          <button type="button" className="btn-icon" title="Refresh fetch logs" aria-label="Refresh fetch logs" disabled={isFetching} onClick={() => refetch()}>{isFetching ? <LoadingIndicator compact label="Refreshing fetch logs" /> : <RefreshCw size={18} />}</button>
          <button type="button" className="btn-icon" title="Download fetch logs" aria-label="Download fetch logs" disabled={downloading} onClick={download}><Download size={18} /></button>
          <button type="button" className="btn-icon text-brand-red" title="Clear fetch logs" aria-label="Clear fetch logs" disabled={clearMutation.isPending}
            onClick={async () => { if (await confirmDialog({ title: 'Clear fetch logs', message: 'Delete retained fetch-failure records?', confirmLabel: 'Clear', destructive: true })) clearMutation.mutate() }}><Trash2 size={18} /></button>
        </>
      )}
    />
    <div className="space-y-2 rounded-xl border border-border bg-bg-card p-3 text-xs text-text-secondary">
      <p>Fetch failures are the JSON request log. The full application debug log includes API timings, sync stages and feature diagnostics when Debug mode is on.</p>
      <p>Persistent files: data/fetch-logs/failures.jsonl and data/logs/pokevault-debug.log. Container output, including the browser helper, is also available through Docker Compose logs.</p>
      <button type="button" className="btn-ghost min-h-11 text-xs" onClick={() => downloadDebugLog().catch(error => toast.error(getApiErrorMessage(error, 'Could not download application debug log')))}><Download size={16} /> Download application debug log</button>
    </div>
    <div className="flex flex-wrap gap-3">
      <label className="relative min-w-0 flex-1"><Search size={16} className="absolute left-3 top-3 text-text-muted" /><input className="input w-full pl-10" value={search} onChange={event => setSearch(event.target.value)} placeholder="Card ID, endpoint, or diagnostic ID" aria-label="Search fetch logs" /></label>
      <select className="select w-full sm:w-44" value={status} aria-label="Fetch HTTP status" onChange={event => setStatus(event.target.value)}>
        <option value="all">All failures</option><option value="network">Network errors</option>
        {[403, 404, 429, 500, 502, 503, 504, 200].map(code => <option key={code} value={code}>HTTP {code}</option>)}
      </select>
    </div>
    {data?.persistent === false && <p role="status" className="text-sm text-yellow">File storage unavailable. Recent failures are available in memory only.</p>}
    {isError && <p role="alert" className="text-brand-red">Could not load fetch logs.</p>}
    {isLoading && <LoadingIndicator label="Loading fetch logs" />}
    <div className="divide-y divide-border">
      {events.map(event => <article key={event.id} className="min-w-0 space-y-3 py-4" aria-label={`Fetch failure ${event.id}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`rounded border px-2 py-1 font-bold ${event.status === 403 ? 'border-brand-red/50 text-brand-red' : 'border-border text-yellow'}`}>{event.status == null ? 'Network' : `HTTP ${event.status}`}</span>
            <span className="font-semibold text-text-secondary">{event.source}</span>
            <span className="text-text-muted">{event.error_type}</span>
          </div>
          <time className="text-xs text-text-muted" dateTime={event.time}>{new Date(event.time).toLocaleString('en-GB')}</time>
        </div>
        <code className="block break-all text-xs text-text-primary">{event.method} {event.url}</code>
        {failureReasons[event.failure_reason] && <p className="text-xs text-yellow">{failureReasons[event.failure_reason]}</p>}
        {event.retry_after_seconds != null && <p className="text-xs text-text-muted">Server requested a retry delay of {event.retry_after_seconds} seconds.</p>}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-text-muted">
          <span className="flex items-center gap-2">ID: <code>{event.id}</code><button type="button" className="btn-icon" title="Copy diagnostic ID" aria-label={`Copy diagnostic ID ${event.id}`}
            onClick={async () => { try { await navigator.clipboard.writeText(event.id); toast.success('Diagnostic ID copied') } catch { toast.error('Could not copy diagnostic ID') } }}><Copy size={13} /></button></span>
          {event.elapsed_ms != null && <span>{event.elapsed_ms} ms</span>}
          {event.request_id && <span className="break-all">Upstream request: <code>{event.request_id}</code></span>}
        </div>
      </article>)}
    </div>
    {!isLoading && !isError && !events.length && <p className="py-10 text-center text-text-muted">No matching fetch failures.</p>}
  </PageContainer>
}

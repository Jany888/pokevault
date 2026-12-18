import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BrainCircuit, FlaskConical, Globe, ScanSearch, Check } from 'lucide-react'
import toast from 'react-hot-toast'
import api, { getApiErrorMessage, setPublicScannerEnabled } from '../api/client'
import { useSettings } from '../contexts/SettingsContext'
import AiScannerSettings from './AiScannerSettings'
import ImageHashLabModal from './ImageHashLabModal'
import Checkbox from './ui/Checkbox'
import LoadingIndicator from './ui/LoadingIndicator'

const RECOMMENDED_MINIMUM_MATCH = 75
const MIN_MATCH_PERCENT = 50
const MAX_MATCH_PERCENT = 95

export default function ScannerSettingsPanel({ helpers }) {
  const client = useQueryClient()
  const { reloadSettings } = useSettings()
  const [saving, setSaving] = useState(false)
  const [savingPublic, setSavingPublic] = useState(false)
  const [selection, setSelection] = useState(null)
  const { data: mode, isPending, isError } = useQuery({
    queryKey: ['scanner-mode'],
    queryFn: () => api.get('/settings/scanner/mode').then(result => result.data),
  })
  const selectedEngine = selection || (mode?.enabled ? mode.engine : null)
  const publicEnabled = mode?.public_enabled !== false
  const togglePublic = async nextEnabled => {
    setSavingPublic(true)
    try {
      const data = await setPublicScannerEnabled(nextEnabled)
      client.setQueryData(['scanner-mode'], data)
      client.invalidateQueries({ queryKey: ['public-scanner-status'] })
      await reloadSettings()
      toast.success(nextEnabled ? 'Public guest card scanner enabled' : 'Public guest card scanner disabled')
    } catch (error) {
      toast.error(getApiErrorMessage(error))
    } finally {
      setSavingPublic(false)
    }
  }
  const save = async body => {
    setSaving(true)
    try {
      const { data } = await api.put('/settings/scanner/mode', {
        engine: body.engine ?? mode?.engine ?? 'ai',
        language: body.language ?? mode?.language ?? 'auto',
        minimum_match: body.minimum_match ?? mode?.minimum_match ?? RECOMMENDED_MINIMUM_MATCH,
      })
      client.setQueryData(['scanner-mode'], data)
      await reloadSettings()
      await client.invalidateQueries({ queryKey: ['scanner-configuration'] })
    } catch (error) { toast.error(getApiErrorMessage(error)) } finally { setSaving(false); setSelection(null) }
  }
  if (isPending) return <LoadingIndicator label="Loading scanner settings" />
  if (isError) return <p role="alert" className="text-brand-red">Scanner settings could not be loaded.</p>
  return <section className="space-y-5">
    <fieldset disabled={saving} className="space-y-3"><legend className="mb-3 text-base font-bold">Choose your scanner</legend>
      <p className="text-xs text-text-muted">Selecting a method enables the administrator scanner. Your AI keys and settings are kept when switching methods.</p>
      <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Scanner method">{[
        { value: 'ai', title: 'AI scanner', detail: 'Use your configured vision provider to read and compare cards.', icon: BrainCircuit },
        { value: 'image_hash', title: 'Image hash scanner', detail: 'Match photos visually against your downloaded card images using perceptual hashes. No AI API key is used.', icon: ScanSearch },
      ].map(({ value, title, detail, icon: Icon }) => <label key={value} className={`relative flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition-colors ${selectedEngine === value ? 'border-brand-red bg-brand-red/10' : 'border-border bg-bg-card hover:bg-bg-elevated'}`}>
        <input type="radio" name="scanner-method" value={value} checked={selectedEngine === value} onChange={() => { setSelection(value); save({ engine: value }) }} className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0" aria-label={title} />
        <span className="rounded-xl border border-border p-2 text-brand-red"><Icon size={22} /></span><span className="min-w-0 flex-1"><span className="font-bold">{title}</span><span className="mt-1 block text-xs text-text-secondary">{detail}</span></span>
        <span className="grid size-5 shrink-0 place-items-center rounded-full border border-border peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-brand-red">{selectedEngine === value && <Check size={14} className="text-brand-red" />}</span>
      </label>)}</div>
    </fieldset>
    {saving && <LoadingIndicator compact label="Saving scanner method" />}
    <div className="rounded-2xl border border-border bg-bg-card p-4 space-y-3" aria-label="Public guest card scanner">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <span className="rounded-xl border border-border p-2 text-brand-red shrink-0"><Globe size={20} aria-hidden="true" /></span>
          <div className="min-w-0 space-y-1">
            <h2 className="font-bold text-text-primary">Public guest card scanner</h2>
            <p className="text-xs text-text-secondary">
              Allow visitors to open <b>Tools → Card Scanner</b> (<code>/scanner</code>) and the top scanner icon to scan cards for prices, public shop availability, Shopping Cart, and Proxy Generator.
            </p>
            <p className="text-xs text-text-muted">
              Guest scans strictly use the free local <b>Image Hash</b> engine (never paid AI API keys) and are rate-limited to 20 scans/minute.
            </p>
          </div>
        </div>
        <label className="inline-flex items-center gap-2 text-xs font-semibold text-text-primary cursor-pointer shrink-0">
          <Checkbox
            checked={publicEnabled}
            disabled={savingPublic}
            onChange={event => togglePublic(event.target.checked)}
            aria-label="Enable public guest card scanner"
          />
          <span>{publicEnabled ? 'Enabled' : 'Disabled'}</span>
        </label>
      </div>
    </div>
    {mode.enabled && (mode.engine === 'image_hash'
      ? <ImageHashSettings mode={mode} save={save} saving={saving} />
      : <AiScannerSettings {...helpers} />)}
  </section>
}

function ImageHashSettings({ mode, save, saving }) {
  const client = useQueryClient()
  const { settings } = useSettings()
  const recommended = mode.recommended_minimum_match || RECOMMENDED_MINIMUM_MATCH
  const [language, setLanguage] = useState(mode.language || 'auto')
  const [minimum, setMinimum] = useState(String(mode.minimum_match ?? recommended))
  const [labOpen, setLabOpen] = useState(false)
  useEffect(() => {
    setLanguage(mode.language || 'auto')
    setMinimum(String(mode.minimum_match ?? recommended))
  }, [mode.language, mode.minimum_match, recommended])
  const { data, isPending, isError } = useQuery({
    queryKey: ['image-hash-index-status'],
    queryFn: () => api.get('/settings/scanner/image-hash/status').then(result => result.data),
    refetchInterval: query => query.state.data?.status === 'running' ? 1500 : false,
  })
  const languages = data?.languages || mode.languages || String(settings.tcgdex_sync_languages || 'en').split(',').map(value => value.trim()).filter(Boolean)
  const selectedLanguage = language === 'auto' || languages.includes(language) ? language : 'auto'
  const parsedMin = Number(minimum)
  const validMin = Number.isInteger(parsedMin) && parsedMin >= MIN_MATCH_PERCENT && parsedMin <= MAX_MATCH_PERCENT
  const run = async (action) => {
    try {
      const result = action === 'cancel'
        ? await api.delete('/settings/scanner/image-hash/index')
        : await api.post(`/settings/scanner/image-hash/index${action === 'rebuild' ? '?rebuild=true' : ''}`)
      client.setQueryData(['image-hash-index-status'], result.data)
      client.invalidateQueries({ queryKey: ['image-hash-index-status'] })
      client.invalidateQueries({ queryKey: ['scanner-configuration'] })
    } catch (error) { toast.error(getApiErrorMessage(error)) }
  }
  return <div className="space-y-4 rounded-2xl border border-border bg-bg-card p-4" aria-label="Image hash scanner settings">
    <div className="space-y-1">
      <h2 className="font-bold">Local image hash catalogue</h2>
      <p className="text-xs text-text-secondary">
        Builds 512-bit multi-region perceptual and color hashes (illustration window, center subject, full card structure and CIE Lab chroma) from your locally downloaded card images, uploaded card overrides and variant artwork for languages selected in Data &amp; Sync. Changing a card&apos;s image updates its hashes automatically. Unchanged images are skipped and no internet requests are made during indexing.
      </p>
      <p className="text-xs text-text-secondary">Catalogue languages (Data &amp; Sync): {languages.join(', ')}</p>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-xs text-text-muted">Scan language
        <select className="select mt-1 w-full" value={selectedLanguage} onChange={event => setLanguage(event.target.value)}>
          {[
            ['auto', 'Automatic (Data & Sync languages)'],
            ['en', 'English'],
            ['ja', 'Japanese'],
            ['ko', 'Korean'],
            ['zh-cn', 'Chinese simplified'],
            ['zh-tw', 'Chinese traditional'],
            ['id', 'Indonesian'],
            ['de', 'German'],
            ['fr', 'French'],
            ['es', 'Spanish'],
            ['it', 'Italian'],
            ['pt', 'Portuguese'],
          ].filter(([value]) => value === 'auto' || languages.includes(value)).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>
      <label className="text-xs text-text-muted">Minimum match score (%) · Recommended: {recommended}%
        <input
          type="number"
          className="input mt-1 w-full"
          min={MIN_MATCH_PERCENT}
          max={MAX_MATCH_PERCENT}
          value={minimum}
          onChange={event => setMinimum(event.target.value)}
        />
      </label>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className="btn-secondary"
        disabled={saving || !validMin}
        onClick={() => save({ engine: 'image_hash', language: selectedLanguage, minimum_match: parsedMin })}
      >
        Save image hash settings
      </button>
      {parsedMin !== recommended && (
        <button type="button" className="btn-ghost text-xs" onClick={() => setMinimum(String(recommended))}>
          Use recommended ({recommended}%)
        </button>
      )}
    </div>
    {isPending ? <LoadingIndicator compact label="Loading image hash index" /> : isError ? <p role="alert">Could not read the image hash index status.</p> : <>
      <p className="text-sm font-semibold">
        {data.indexed_cards || 0} cards indexed{data.total_catalogue_cards ? ` of ${data.total_catalogue_cards}` : ''}{data.indexed_images ? ` (${data.indexed_images} images)` : ''} · {data.status}
      </p>
      {data.status !== 'running' && (data.total_catalogue_cards || 0) > 0 && (data.indexed_cards || 0) === 0 && (
        <p role="status" className="rounded-xl border border-yellow/30 bg-yellow/10 p-3 text-xs text-yellow">
          No cards are indexed yet ({data.total_catalogue_cards} catalogue cards in active languages). Click <b>Build / update hash index</b> after importing or syncing a database so visual scanning can match your local card images.
        </p>
      )}
      {data.status !== 'running' && (data.indexed_cards || 0) > 0 && (data.missing_local_images || 0) > 0 && (
        <p className="text-xs text-text-muted">
          {data.missing_local_images} catalogue cards do not have downloaded local artwork yet or are awaiting an index update.
        </p>
      )}
      {data.available === false && <p role="alert" className="text-xs text-yellow">ImageHash is not installed in the running image. Rebuild the Docker image to enable visual hash scanning.</p>}
      {data.error && <p role="alert" className="text-xs text-brand-red">{data.error}</p>}
      {data.status === 'running' && <>
        <progress aria-label="Image hash indexing progress" className="h-2 w-full accent-brand-red" max={data.total || 1} value={data.current || 0} />
        <p className="text-xs text-text-muted">{data.current}/{data.total} cards checked · {data.changed} updated · {data.failed} failed</p>
      </>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" disabled={data.status === 'running' || data.available === false} onClick={() => run('update')}>Build / update hash index</button>
        <button type="button" className="btn-secondary" disabled={data.status === 'running' || data.available === false} onClick={() => run('rebuild')}>Rebuild all</button>
        <button type="button" className="btn-secondary inline-flex items-center gap-1.5" disabled={data.available === false} onClick={() => setLabOpen(true)}>
          <FlaskConical size={16} /> Open Image Hash Lab
        </button>
        {data.status === 'running' && <button type="button" className="btn-ghost text-brand-red" onClick={() => run('cancel')}>Cancel indexing</button>}
      </div>
    </>}
    <p className="text-xs text-text-muted">
      All matching cards at or above {validMin ? `${parsedMin}%` : `${recommended}%`} are returned so you can review reprints, languages and variants before adding a card. Lower the threshold if sleeved or varied lighting misses matches; raise it if too many unrelated cards appear.
    </p>
    <ImageHashLabModal
      isOpen={labOpen}
      onClose={() => setLabOpen(false)}
      languages={languages}
      initialLanguage={selectedLanguage}
      initialMinimum={validMin ? parsedMin : recommended}
      minPercent={MIN_MATCH_PERCENT}
      maxPercent={MAX_MATCH_PERCENT}
    />
  </div>
}

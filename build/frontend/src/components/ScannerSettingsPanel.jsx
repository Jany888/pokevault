import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BrainCircuit, ScanText, Check } from 'lucide-react'
import toast from 'react-hot-toast'
import api, { getApiErrorMessage } from '../api/client'
import { useSettings } from '../contexts/SettingsContext'
import AiScannerSettings from './AiScannerSettings'
import LoadingIndicator from './ui/LoadingIndicator'

export default function ScannerSettingsPanel({ helpers }) {
  const client = useQueryClient()
  const { reloadSettings } = useSettings()
  const [saving, setSaving] = useState(false)
  const [selection, setSelection] = useState(null)
  const { data: mode, isPending, isError } = useQuery({ queryKey: ['scanner-mode'], queryFn: () => api.get('/settings/scanner/mode').then(result => result.data) })
  const selectedEngine = selection || (mode?.enabled ? mode.engine : null)
  const save = async body => {
    setSaving(true)
    try {
      const { data } = await api.put('/settings/scanner/mode', { ...mode, ...body, enabled: undefined })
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
        { value: 'ocr', title: 'OCR scanner', detail: 'Read text locally and match it against your indexed card images. No AI API key is used.', icon: ScanText },
      ].map(({ value, title, detail, icon: Icon }) => <label key={value} className={`relative flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition-colors ${selectedEngine === value ? 'border-brand-red bg-brand-red/10' : 'border-border bg-bg-card hover:bg-bg-elevated'}`}>
        <input type="radio" name="scanner-method" value={value} checked={selectedEngine === value} onChange={() => { setSelection(value); save({ engine: value }) }} className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0" aria-label={title} />
        <span className="rounded-xl border border-border p-2 text-brand-red"><Icon size={22} /></span><span className="min-w-0 flex-1"><span className="font-bold">{title}</span><span className="mt-1 block text-xs text-text-secondary">{detail}</span></span>
        <span className="grid size-5 shrink-0 place-items-center rounded-full border border-border peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-brand-red">{selectedEngine === value && <Check size={14} className="text-brand-red" />}</span>
      </label>)}</div>
    </fieldset>
    {saving && <LoadingIndicator compact label="Saving scanner method" />}
    {mode.enabled && (mode.engine === 'ocr' ? <OcrSettings mode={mode} save={save} saving={saving} /> : <AiScannerSettings {...helpers} />)}
  </section>
}

function OcrSettings({ mode, save, saving }) {
  const client = useQueryClient()
  const { settings } = useSettings()
  const [language, setLanguage] = useState(mode.language || 'auto')
  const [minimum, setMinimum] = useState(mode.minimum_match || 60)
  const { data, isPending, isError } = useQuery({ queryKey: ['ocr-index-status'], queryFn: () => api.get('/settings/scanner/ocr/status').then(result => result.data), refetchInterval: query => query.state.data?.status === 'running' ? 1500 : false })
  const languages = data?.languages || mode.languages || String(settings.tcgdex_sync_languages || 'en').split(',').map(value => value.trim()).filter(Boolean)
  const selectedLanguage = language === 'auto' || languages.includes(language) ? language : 'auto'
  const run = async cancel => {
    try {
      const result = await (cancel ? api.delete('/settings/scanner/ocr/index') : api.post('/settings/scanner/ocr/index'))
      client.setQueryData(['ocr-index-status'], result.data)
      client.invalidateQueries({ queryKey: ['ocr-index-status'] })
    } catch (error) { toast.error(getApiErrorMessage(error)) }
  }
  return <div className="space-y-4 rounded-2xl border border-border bg-bg-card p-4" aria-label="OCR scanner settings">
    <h2 className="font-bold">Local OCR catalogue</h2><p className="text-xs text-text-secondary">Build an index from downloaded card images and your corrections, only for languages selected in Data &amp; Sync. Language changes refresh an existing index; removed languages are excluded from recognition immediately. Unchanged images reuse their OCR text. The first build can take a long time; you can cancel and resume it.</p>
    <p className="text-xs text-text-secondary">Catalogue languages (Data &amp; Sync): {languages.join(', ')}</p>
    <div className="grid gap-3 sm:grid-cols-2"><label className="text-xs text-text-muted">Scan language<select className="select mt-1 w-full" value={selectedLanguage} onChange={event => setLanguage(event.target.value)}>{[['auto', 'Automatic (Data & Sync languages)'], ['en', 'English'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh-cn', 'Chinese simplified'], ['zh-tw', 'Chinese traditional'], ['id', 'Indonesian'], ['de', 'German'], ['fr', 'French'], ['es', 'Spanish'], ['it', 'Italian'], ['pt', 'Portuguese']].filter(([value]) => value === 'auto' || languages.includes(value)).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
      <label className="text-xs text-text-muted">Minimum match score (%)<input type="number" className="input mt-1 w-full" min="60" max="95" value={minimum} onChange={event => setMinimum(event.target.value)} /></label></div>
    <button className="btn-secondary" disabled={saving || !Number.isInteger(Number(minimum)) || Number(minimum) < 60 || Number(minimum) > 95} onClick={() => save({ engine: 'ocr', language: selectedLanguage, minimum_match: Number(minimum) })}>Save OCR settings</button>
    {isPending ? <LoadingIndicator compact label="Loading OCR index" /> : isError ? <p role="alert">Could not read the OCR index status.</p> : <>
      <p className="text-sm font-semibold">{data.indexed_cards || 0} cards indexed · {data.status}</p>
      {data.available === false && <p role="alert" className="text-xs text-yellow">OCR is not installed in the running image. Rebuild the Docker image to install the scanner and language models.</p>}
      {data.error && <p role="alert" className="text-xs text-brand-red">{data.error}</p>}
      {data.status === 'running' && <><progress aria-label="OCR indexing progress" className="h-2 w-full accent-brand-red" max={data.total || 1} value={data.current || 0} /><p className="text-xs text-text-muted">{data.current}/{data.total} cards checked · {data.changed} updated · {data.failed} failed</p></>}
      <div className="flex flex-wrap gap-2"><button className="btn-primary" disabled={data.status === 'running' || data.available === false} onClick={() => run(false)}>Build / update OCR index</button>{data.status === 'running' && <button className="btn-ghost text-brand-red" onClick={() => run(true)}>Cancel indexing</button>}</div>
    </>}
    <p className="text-xs text-text-muted">Only matches at or above the selected score are shown. A score measures text similarity, not certainty. OCR cannot identify holo finishes: review the set and choose a variant before adding it to your cart. Multiple uploaded photos are processed individually in Scan Queue.</p>
  </div>
}

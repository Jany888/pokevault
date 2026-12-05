import { useRef, useState } from 'react'
import { Download, Upload } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { downloadCatalogue, importCatalogue, getApiErrorMessage } from '../api/client'
import Checkbox from './ui/Checkbox'
import HelpTooltip from './ui/HelpTooltip'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import { useSettings } from '../contexts/SettingsContext'

export default function CatalogueTransfer() {
  const [busy, setBusy] = useState(''), [uploads, setUploads] = useState(false), [languages, setLanguages] = useState(true)
  const [images, setImages] = useState(false)
  const [progress, setProgress] = useState(null)
  const input = useRef(), confirm = useConfirmDialog(), queryClient = useQueryClient(), { reloadSettings } = useSettings()
  const run = async (operation, action) => {
    setBusy(operation); setProgress(null)
    try { await action() } catch (error) { toast.error(error.response ? await getApiErrorMessage(error) : error.message) } finally { setBusy('') }
  }
  const upload = async event => {
    const file = event.target.files?.[0]; event.target.value = ''
    if (!file) return
    if (file.size > 2 * 1024 ** 3) { toast.error('Catalogue must be 2 GiB or smaller'); return }
    if (!await confirm({ title: 'Import card catalogue', message: 'Add missing official cards, variants, prices, and cached artwork from this catalogue. Existing cards, images, collections, binders, decks, graded cards, and Pokédex progress are preserved.', confirmLabel: 'Import catalogue' })) return
    await run('import', async () => {
      const result = await importCatalogue(file, languages)
      await queryClient.invalidateQueries()
      await reloadSettings?.()
      toast.success(`${result.imported.cards} cards and ${result.imported.card_variants} variants added.`)
    })
  }
  return <section aria-label="Share card catalogue" className="space-y-4 rounded-2xl border border-border bg-bg-card p-4 sm:p-5">
    <div className="flex items-center gap-2"><h2 className="text-base font-bold">Share card catalogue</h2><HelpTooltip label="Catalogue export">Share official sets, card metadata, variants, RAW prices, price history, and cached catalogue/variant images. Collections, ownership, Pokédex preferences, binders, decks, graded records, carts, accounts, contacts, and API keys are excluded. Import this file using Import catalogue on another PokeVault installation.</HelpTooltip></div>
    <p className="text-xs text-text-muted">Give another installation a head start without waiting for the scraper. Your personal collection stays here. This is separate from a full personal backup.</p>
    <label className="flex items-start gap-2 text-xs text-text-secondary"><Checkbox checked={images} onChange={event => setImages(event.target.checked)} disabled={Boolean(busy)} />Include cached catalogue and verified variant artwork. Metadata-only is recommended for large catalogues; images can download on the receiving installation. Exports must stay below 2 GiB.</label>
    <label className="flex items-start gap-2 text-xs text-text-secondary"><Checkbox checked={uploads} onChange={event => setUploads(event.target.checked)} disabled={Boolean(busy)} />Include my uploaded corrections to official card artwork. Private collection photos and list covers are always excluded.</label>
    <div className="flex flex-wrap gap-2"><button type="button" className="btn-primary" disabled={Boolean(busy)} onClick={() => run('export', () => downloadCatalogue(uploads, images, setProgress))}><Download size={15} />{busy === 'export' ? 'Exporting catalogue…' : 'Export catalogue'}</button><button type="button" className="btn-ghost" disabled={Boolean(busy)} onClick={() => input.current.click()}><Upload size={15} />{busy === 'import' ? 'Importing catalogue…' : 'Import catalogue'}</button></div>
    {busy === 'export' && progress && <div className="space-y-2" role="status"><p className="text-xs text-text-secondary">{String(progress.phase || 'Queued').replaceAll('_', ' ')} · {progress.percent || 0}%{progress.total > 0 ? ` · ${progress.current}/${progress.total}` : ''}</p><progress aria-label="Catalogue export progress" max="100" value={progress.percent || 0} className="h-2 w-full accent-brand-red" /></div>}
    <label className="flex items-center gap-2 text-xs text-text-secondary"><Checkbox checked={languages} onChange={event => setLanguages(event.target.checked)} disabled={Boolean(busy)} />Enable imported card languages</label>
    <p className="text-xs text-text-muted">Imports add missing data only. Your existing images, prices, and personal lists take priority. Use a catalogue from the same app version, up to 2 GiB. No restart is needed.</p>
    {busy && <p role="status" className="text-xs text-text-secondary">{busy === 'export' ? 'Preparing catalogue download…' : 'Importing catalogue…'} Large image libraries can take several minutes.</p>}
    <input ref={input} type="file" accept=".sqlite3" aria-label="Card catalogue file" className="hidden" onChange={upload} />
  </section>
}

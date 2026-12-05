import { useState } from 'react'
import { Download } from 'lucide-react'
import Modal from '../ui/Modal'
import { buildCollectionExport, collectionExportEntries, COLLECTION_EXPORT_SCOPES, downloadCollectionExport } from '../../utils/collectionExport'

export default function CollectionExportDialog({ collection, entries, currentEntries, sort, currency, onClose }) {
  const [scope, setScope] = useState('current')
  const [format, setFormat] = useState('csv')
  const [error, setError] = useState('')
  const count = collectionExportEntries(entries, currentEntries, scope, sort).length
  return <Modal isOpen title="Export collection" onClose={onClose} size="md">
    <div className="space-y-4 p-4 sm:p-5">
      <p className="break-words text-sm font-bold">{collection.name}</p>
      <p className="text-xs text-text-secondary">Card details, exact variants, owned/missing/trade quantities and prices. No images, photos or image links are included.</p>
      <label className="block text-xs text-text-secondary">Cards to export
        <select className="select mt-1 min-h-11 w-full min-w-0" aria-label="Cards to export" value={scope} onChange={event => { setScope(event.target.value); setError('') }}>
          {COLLECTION_EXPORT_SCOPES.map(([value, label]) => <option key={value} value={value}>{label} ({collectionExportEntries(entries, currentEntries, value, sort).length})</option>)}
        </select>
      </label>
      <p className="text-xs text-text-muted">Current view follows your search, filters and sorting. Other scopes use the whole collection in the selected sort order. Hidden variants are excluded except in Hidden cards, All variants, or a current view that includes them.</p>
      <label className="block text-xs text-text-secondary">File format
        <select className="select mt-1 min-h-11 w-full min-w-0" aria-label="Collection export format" value={format} onChange={event => { setFormat(event.target.value); setError('') }}><option value="csv">CSV (spreadsheet)</option><option value="json">JSON</option></select>
      </label>
      <p role="status" className="text-sm font-semibold">{count} {count === 1 ? 'card variant' : 'card variants'} to export</p>
      {!count && <p className="text-xs text-text-muted">No cards match this scope. Choose another scope or change the collection filters.</p>}
      {error && <p role="alert" className="text-sm text-brand-red">{error}</p>}
      <button type="button" className="btn-primary min-h-11 w-full" disabled={!count} onClick={() => {
        try { downloadCollectionExport(buildCollectionExport({ collection, entries, currentEntries, scope, sort, format, currency })); setError('') }
        catch { setError('Could not download the collection. Please try again.') }
      }}><Download size={16} aria-hidden="true" /> Download {format.toUpperCase()}</button>
    </div>
  </Modal>
}

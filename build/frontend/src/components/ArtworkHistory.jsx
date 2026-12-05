import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RotateCcw } from 'lucide-react'
import toast from 'react-hot-toast'
import { getApiErrorMessage, getArtworkHistory, getArtworkHistoryImage, restoreArtworkHistory } from '../api/client'
import { invalidateChecklistState } from '../utils/queryInvalidation'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import Modal from './ui/Modal'
import LoadingIndicator from './ui/LoadingIndicator'
import Pagination from './ui/Pagination'
import ImageZoomOverlay from './ImageZoomOverlay'

export default function ArtworkHistory({ onClose }) {
  const [page, setPage] = useState(1), [search, setSearch] = useState('')
  const [preview, setPreview] = useState(null)
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.src) }, [preview])
  const queryClient = useQueryClient(), confirm = useConfirmDialog()
  const { data, isPending, isError, isFetching } = useQuery({ queryKey: ['variant-artwork', 'history', page, search], queryFn: () => getArtworkHistory({ page, q: search }) })
  const restore = useMutation({ mutationFn: restoreArtworkHistory, onSuccess: async () => { await invalidateChecklistState(queryClient); toast.success('Previous artwork and review status restored') }, onError: error => toast.error(getApiErrorMessage(error)) })
  const pages = Math.max(1, Math.ceil((data?.total || 0) / 20))
  const view = useMutation({ mutationFn: item => getArtworkHistoryImage(item.id, item.images.manual ? 'manual' : 'downloaded'), onSuccess: (image, item) => setPreview({ src: URL.createObjectURL(image), alt: `Previous image: ${item.card_name}` }), onError: error => toast.error(getApiErrorMessage(error)) })
  return <><Modal isOpen title="Image review history" size="lg" onClose={onClose} isObscured={Boolean(preview)}><div className="space-y-4 p-4 sm:p-5">
    <p className="text-xs text-text-muted">Uploads, removals, review decisions, and replaced downloads are saved here from this update onward. Undo restores the image and review state from before that change. Undo itself is recorded, so it can also be reversed. Full backups include this history.</p>
    <label className="block text-xs text-text-secondary">Search image history<input type="search" className="input mt-1 w-full" value={search} maxLength={255} onChange={event => { setSearch(event.target.value); setPage(1) }} /></label>
    {isError && <p role="alert" className="text-brand-red text-xs">Could not load image history.</p>}
    {isPending && <LoadingIndicator compact label="Loading history" />}
    <Pagination page={page} pages={pages} onChange={setPage} disabled={isFetching} label="Image history" position="top" />
    {(data?.items || []).map(item => <article key={item.id} className="space-y-2 rounded-xl border border-border p-3"><p className="text-sm font-semibold">{item.card_name} #{item.number} · {item.variant}</p><p className="text-xs text-text-secondary">{item.action}</p><p className="text-xs text-text-muted">{new Date(item.created_at).toLocaleString()}</p><p className="text-xs text-text-muted">Previous image: {item.images.manual ? 'uploaded correction' : item.images.downloaded ? 'downloaded variant' : 'catalogue/default artwork'}</p><div className="flex flex-wrap gap-2">{(item.images.manual || item.images.downloaded) && <button type="button" className="btn-ghost text-xs" disabled={view.isPending} onClick={() => view.mutate(item)}>Preview previous image</button>}<button type="button" className="btn-ghost text-xs" disabled={restore.isPending} onClick={async () => { if (await confirm({ title: 'Undo image change', message: `Restore the image and review status from before “${item.action}” for ${item.card_name}? The current state will also be saved to history.`, confirmLabel: 'Undo change' })) restore.mutate(item.id) }}><RotateCcw size={14} />Undo this change</button></div></article>)}
    {!isPending && !isError && !data?.items?.length && <p className="text-xs text-text-muted">No image changes recorded yet.</p>}
    <Pagination page={page} pages={pages} onChange={setPage} disabled={isFetching} label="Image history" position="bottom" />
  </div></Modal>{preview && <ImageZoomOverlay {...preview} onClose={() => setPreview(null)} />}</>
}

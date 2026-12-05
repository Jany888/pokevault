import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ImagePlus, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { deleteSlabPhoto, getApiErrorMessage, getSlabPhoto, uploadSlabPhoto } from '../../api/client'
import { useAuth } from '../../contexts/AuthContext'
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext'
import { invalidateChecklistState } from '../../utils/queryInvalidation'
import LoadingImage from '../ui/LoadingImage'
import LoadingIndicator from '../ui/LoadingIndicator'

function Photo({ listId, entry, side, editable, onPreview }) {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const confirm = useConfirmDialog()
  const url = entry.slab_photos?.[side]
  const [blobUrl, setBlobUrl] = useState(null)
  const { data, isError, isFetching } = useQuery({ queryKey: ['slab-photo', user?.id, listId, entry.id, side, url],
    queryFn: ({ signal }) => getSlabPhoto(url, signal), enabled: Boolean(user && url), staleTime: Infinity, retry: false })
  useEffect(() => {
    if (!data || !user) { setBlobUrl(null); return }
    const next = URL.createObjectURL(data); setBlobUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [data, user?.id])
  const src = user ? blobUrl : url
  const save = useMutation({ mutationFn: file => file ? uploadSlabPhoto(listId, entry.id, side, file) : deleteSlabPhoto(listId, entry.id, side),
    onSuccess: async () => { await invalidateChecklistState(queryClient); toast.success('Slab photo updated') }, onError: error => toast.error(getApiErrorMessage(error)) })
  return <div className="min-w-0 space-y-2 rounded-xl border border-border bg-bg-card p-3">
    <p className="text-xs font-semibold capitalize">{side} slab photo</p>
    {src ? <button type="button" className="block w-full cursor-zoom-in" aria-label={`Enlarge ${side} slab photo`} onClick={() => onPreview({ src, alt: `${entry.card.name} ${side} slab photo` })}><LoadingImage src={src} alt={`${side} slab photo`} className="h-44 w-full rounded object-contain" /></button>
      : <div className="flex h-44 items-center justify-center text-xs text-text-muted">{isFetching || save.isPending ? <LoadingIndicator compact label="Loading slab photo" /> : isError ? 'Photo could not be loaded' : 'No photo'}</div>}
    {editable && <>
      <label className={`btn-ghost min-h-11 w-full cursor-pointer text-xs ${save.isPending ? 'pointer-events-none opacity-50' : ''}`}><ImagePlus size={15} aria-hidden="true" /> {url ? 'Replace' : 'Upload'} {side}
        <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" aria-label={`Upload ${side} slab photo`} disabled={save.isPending} onChange={async event => {
          const file = event.target.files?.[0]; event.target.value = ''
          if (!file) return
          if (file.size > 12 * 1024 * 1024) { toast.error('Image must be 12 MiB or smaller'); return }
          if (url && !await confirm({ title: 'Replace slab photo?', message: `Replace the ${side} photo for ${entry.card.name}?`, confirmLabel: 'Replace photo' })) return
          save.mutate(file)
        }} />
      </label>
      {url && <button type="button" className="btn-ghost min-h-11 w-full text-xs text-brand-red" disabled={save.isPending} onClick={async () => {
        if (!await confirm({ title: 'Delete slab photo?', message: `Remove the ${side} photo for ${entry.card.name}?`, confirmLabel: 'Continue', destructive: true })) return
        if (await confirm({ title: 'Permanently delete photo?', message: 'This photo can only be recovered from a database backup. Catalogue artwork and the slab record stay saved.', confirmLabel: 'Delete photo', destructive: true })) save.mutate(null)
      }}><Trash2 size={14} aria-hidden="true" /> Delete {side} photo</button>}
      {save.isPending && <LoadingIndicator compact label="Saving slab photo" />}
    </>}
  </div>
}

export default function SlabPhotos(props) {
  if (!props.editable && !Object.keys(props.entry.slab_photos || {}).length) return null
  return <section className="space-y-2" aria-label="Slab photographs">
    <h3 className="text-sm font-semibold">Slab photographs</h3>
    <p className="text-xs text-text-muted">Photos belong to this slab record. Guests can see them when the graded collection is published. Catalogue artwork stays intact.</p>
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">{['front', 'back'].map(side => <Photo key={`${props.entry.id}:${side}`} {...props} side={side} />)}</div>
  </section>
}

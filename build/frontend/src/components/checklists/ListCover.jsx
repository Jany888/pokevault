import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ImagePlus, Image as ImageIcon, Save, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { deleteChecklistListImage, getApiErrorMessage, getChecklistListImage, uploadChecklistListImage } from '../../api/client'
import { useAuth } from '../../contexts/AuthContext'
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext'
import { invalidateChecklistState } from '../../utils/queryInvalidation'
import Modal from '../ui/Modal'
import CoverCropper from './CoverCropper'

export function ListCoverImage({ list, className = '', children }) {
  const { user } = useAuth()
  const [preview, setPreview] = useState(null)
  const { data } = useQuery({
    queryKey: ['list-cover', list.id, list.image_url, user?.id || 'guest'],
    queryFn: ({ signal }) => getChecklistListImage(list.id, { v: new URL(list.image_url, window.location.origin).searchParams.get('v') }, signal),
    enabled: Boolean(user && list.image_url), staleTime: Infinity, retry: false,
  })
  useEffect(() => {
    if (!data || !user) { setPreview(null); return undefined }
    const url = URL.createObjectURL(data)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [data, user?.id])
  // Private images use authenticated blob requests; tokens never enter img URLs.
  const src = user ? preview : list.is_public && ['binder', 'graded'].includes(list.type) ? list.image_url : null
  return <div className={`flex shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-bg-elevated/40 ${className}`}>
    {src ? <img key={src} src={src} alt={`${list.name} collection image`} className="h-full w-full object-contain" loading="lazy" /> : children || <ImageIcon size={28} className="text-text-muted" aria-hidden="true" />}
  </div>
}

function ListCoverEditor({ list, onClose }) {
  const queryClient = useQueryClient()
  const confirm = useConfirmDialog()
  const input = useRef(null)
  const [file, setFile] = useState(null)
  const [prepared, setPrepared] = useState(null)
  const save = useMutation({
    mutationFn: action => action === 'remove' ? deleteChecklistListImage(list.id) : uploadChecklistListImage(list.id, prepared),
    onSuccess: async (_, action) => {
      queryClient.removeQueries({ queryKey: ['list-cover', list.id] })
      await invalidateChecklistState(queryClient)
      toast.success(action === 'remove' ? 'Collection image removed' : 'Collection image saved')
      onClose()
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  return <Modal isOpen title="Collection image" onClose={save.isPending ? undefined : onClose} size="md">
    <div className="space-y-4 p-4 sm:p-5">
      <p className="break-words text-base font-bold">{list.name}</p>
      {file ? <CoverCropper file={file} onReady={setPrepared} />
        : <ListCoverImage list={list} className="h-52 w-full" />}
      <p className="text-xs text-text-muted">Shown on this collection's tile and detail page. Uploaded images are included in full database backups.{list.is_public && ['binder', 'graded'].includes(list.type) ? ' This collection and its image are visible to guests.' : ''}</p>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" aria-label="Collection cover image" className="hidden" disabled={save.isPending} onChange={event => {
        const selected = event.target.files?.[0]
        if (!selected) return
        if (selected.size > 32 * 1024 * 1024) { toast.error('Source image must be 32 MiB or smaller'); event.target.value = ''; return }
        setPrepared(null)
        setFile(selected)
      }} />
      <div className="rounded-xl border border-border bg-bg-elevated/40 p-4">
        <button type="button" className="btn-secondary w-full" disabled={save.isPending} onClick={() => input.current?.click()}><ImagePlus size={16} /> Choose image</button>
        <p className="mt-2 break-words text-center text-xs text-text-muted">{file?.name || 'JPEG, PNG, or WebP · up to 32 MiB; resized before uploading'}</p>
      </div>
      <button type="button" className="btn-primary w-full" disabled={!prepared || save.isPending} onClick={() => save.mutate('save')}><Save size={16} /> {save.isPending ? 'Saving…' : 'Save image'}</button>
      {list.image_url && <button type="button" className="btn-ghost w-full text-brand-red" disabled={save.isPending} onClick={async () => {
        if (await confirm({ title: 'Remove collection image', message: `Remove the image for ${list.name}? The cards in this collection will stay unchanged.`, confirmLabel: 'Remove image', destructive: true })) save.mutate('remove')
      }}><Trash2 size={16} /> Remove image</button>}
    </div>
  </Modal>
}

export function ListCoverAction({ list, compact = false }) {
  const { user } = useAuth()
  const [editing, setEditing] = useState(false)
  if (user?.role !== 'admin' || !['binder', 'deck', 'graded'].includes(list?.type)) return null
  const label = `${list.image_url ? 'Change' : 'Set'} ${list.name} image`
  return <>
    <button type="button" className={`btn-ghost ${compact ? 'p-2' : ''}`} title={label} aria-label={label} onClick={() => setEditing(true)}><ImagePlus size={16} />{!compact && <span>{list.image_url ? 'Change image' : 'Set image'}</span>}</button>
    {editing && <ListCoverEditor list={list} onClose={() => setEditing(false)} />}
  </>
}

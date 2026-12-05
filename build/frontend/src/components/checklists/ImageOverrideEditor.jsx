import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ImagePlus, RotateCcw, Save } from 'lucide-react'
import toast from 'react-hot-toast'
import { getApiErrorMessage, resetCardImage, restoreOriginalCardImage, uploadCardImage } from '../../api/client'
import { resolveCardImageUrl } from '../../utils/imageUrl'
import { invalidateChecklistState } from '../../utils/queryInvalidation'
import Modal from '../ui/Modal'
import CardPrice from '../CardPrice'
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext'
import LoadingIndicator from '../ui/LoadingIndicator'

export default function ImageOverrideEditor({ card, variantKey = null, variantName = null, imageUrl, hasOverride = false, onClose }) {
  const queryClient = useQueryClient()
  const confirm = useConfirmDialog()
  const fileInput = useRef(null)
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState(null)
  useEffect(() => {
    if (!file) { setPreview(null); return undefined }
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  const mutation = useMutation({
    mutationFn: action => action === 'restore' ? restoreOriginalCardImage(card.id, variantKey) : action === 'reset' ? resetCardImage(card.id, variantKey) : uploadCardImage(card.id, file, variantKey),
    onSuccess: async (_, action) => {
      await Promise.all([
        invalidateChecklistState(queryClient),
        queryClient.invalidateQueries({ queryKey: ['card-search'] }),
        queryClient.invalidateQueries({ queryKey: ['custom-cards'] }),
        queryClient.invalidateQueries({ queryKey: ['saved-view-results'] }),
        queryClient.invalidateQueries({ queryKey: ['shopping-cart-quote'] }),
      ])
      toast.success(action === 'restore' ? 'Original image downloaded and restored' : action === 'reset' ? 'Default image restored' : 'Corrected image saved')
      onClose()
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const restore = async action => {
    if (!await confirm({ title: action === 'reset' ? 'Remove corrected image?' : 'Restore original image?',
      message: `${card.name}${variantName ? ` · ${variantName}` : ''} will use ${action === 'reset' ? 'the default artwork' : 'a fresh download from the original image URL'}. This replaces the current image in every list.`,
      confirmLabel: action === 'reset' ? 'Remove correction' : 'Restore original', destructive: true })) return
    mutation.mutate(action)
  }
  return <Modal isOpen title="Replace card image" onClose={mutation.isPending ? undefined : onClose} size="md">
    <div className="space-y-4 p-4 sm:p-5">
      <div className="min-w-0">
        <p className="break-words text-base font-bold">{card.name} · #{card.number}</p>
        <p className="mt-1 break-words text-xs text-text-muted">{variantName || 'Default card artwork'} · {card.lang?.toUpperCase()}</p>
        <CardPrice card={card} variant={variantName} className="mt-1 text-xs font-semibold text-green" />
      </div>
      <img src={preview || imageUrl || resolveCardImageUrl(card)} alt="Corrected image preview" className="mx-auto h-64 max-w-full rounded-xl object-contain" />
      <p className="text-xs text-text-muted">{variantKey ? 'Replaces this exact variant in all lists.' : 'Replaces the default artwork for this card. Individual variant images take priority.'} Images are served from local disk. Uploaded corrections are also preserved in full database backups.</p>
      <div className="rounded-xl border border-border bg-bg-elevated/40 p-4">
        <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" aria-label="Corrected card image"
          disabled={mutation.isPending} onChange={event => {
            const selected = event.target.files?.[0]
            if (!selected) return
            if (selected.size > 12 * 1024 * 1024) { toast.error('Image must be 12 MiB or smaller'); event.target.value = ''; return }
            setFile(selected)
          }} />
        <button type="button" className="btn-secondary w-full" disabled={mutation.isPending} onClick={() => fileInput.current?.click()}><ImagePlus size={17} /> Choose image</button>
        <p className="mt-2 break-words text-center text-xs text-text-muted">{file?.name || 'JPEG, PNG, or WebP · up to 12 MiB'}</p>
      </div>
      <button type="button" className="btn-primary w-full" disabled={!file || mutation.isPending} onClick={() => mutation.mutate('upload')}>{mutation.isPending && mutation.variables === 'upload' ? <LoadingIndicator compact label="Saving image" /> : <><Save size={16} /> Save image</>}</button>
      {hasOverride && <button type="button" className="btn-ghost w-full" disabled={mutation.isPending} onClick={() => restore('reset')}><RotateCcw size={16} /> {variantKey ? 'Use default image' : 'Use catalogue image'}</button>}
      {!card.is_custom && <button type="button" className="btn-secondary w-full" disabled={mutation.isPending} aria-label="Restore original from URL" onClick={() => restore('restore')}>{mutation.isPending && mutation.variables === 'restore' ? <LoadingIndicator compact label="Downloading original image" /> : <><RotateCcw size={16} /> Restore original from URL</>}</button>}
    </div>
  </Modal>
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Crop, Maximize2, RotateCcw, RotateCw } from 'lucide-react'
import toast from 'react-hot-toast'
import Modal from '../ui/Modal'
import Checkbox from '../ui/Checkbox'
import {
  createDefaultCardCrop,
  FULL_PHOTO_CROP,
  getRotatedDimensions,
  moveCropRect,
  normalizeRotation,
  renderCroppedRotatedFile,
  resizeCropRect,
} from '../../utils/photoCrop'

const HANDLES = [
  { id: 'nw', className: '-left-2 -top-2 cursor-nwse-resize', label: 'Resize top-left corner' },
  { id: 'ne', className: '-right-2 -top-2 cursor-nesw-resize', label: 'Resize top-right corner' },
  { id: 'sw', className: '-left-2 -bottom-2 cursor-nesw-resize', label: 'Resize bottom-left corner' },
  { id: 'se', className: '-right-2 -bottom-2 cursor-nwse-resize', label: 'Resize bottom-right corner' },
]

/**
 * Manual crop & rotate step for uploaded card photos before visual scanning.
 * Helps isolate a card from busy backgrounds, binder sleeves, or glare.
 */
export default function PhotoCropRotateModal({
  isOpen,
  file,
  onCancel,
  onConfirm,
  onUseOriginal,
  confirmLabel = 'Scan cropped card',
  skipLabel = 'Scan full photo',
  title = 'Crop & rotate card photo',
}) {
  const [sourceUrl, setSourceUrl] = useState('')
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 })
  const [rotation, setRotation] = useState(0)
  const [crop, setCrop] = useState(FULL_PHOTO_CROP)
  const [lockAspect, setLockAspect] = useState(true)
  const [busy, setBusy] = useState(false)

  const imgRef = useRef(null)
  const stageRef = useRef(null)
  const dragRef = useRef(null)

  useEffect(() => {
    if (!isOpen || !file) {
      setSourceUrl('')
      setNaturalSize({ width: 0, height: 0 })
      setRotation(0)
      setCrop(FULL_PHOTO_CROP)
      return undefined
    }
    const url = URL.createObjectURL(file)
    setSourceUrl(url)
    setRotation(0)
    return () => URL.revokeObjectURL(url)
  }, [isOpen, file])

  const rotatedSize = useMemo(
    () => getRotatedDimensions(naturalSize.width, naturalSize.height, rotation),
    [naturalSize.width, naturalSize.height, rotation],
  )
  const containerAspect = rotatedSize.width / Math.max(1, rotatedSize.height)

  // Draw rotated preview onto a display canvas so the stage aspect ratio always matches rotation.
  const previewCanvasRef = useRef(null)
  useEffect(() => {
    const canvas = previewCanvasRef.current
    const img = imgRef.current
    if (!canvas || !img || !naturalSize.width || !naturalSize.height) return
    const maxPreview = 720
    const scale = Math.min(1, maxPreview / Math.max(rotatedSize.width, rotatedSize.height))
    const drawW = Math.max(1, Math.round(rotatedSize.width * scale))
    const drawH = Math.max(1, Math.round(rotatedSize.height * scale))
    canvas.width = drawW
    canvas.height = drawH
    const ctx = canvas.getContext('2d')
    ctx.clearRect(0, 0, drawW, drawH)
    ctx.save()
    ctx.translate(drawW / 2, drawH / 2)
    ctx.rotate((normalizeRotation(rotation) * Math.PI) / 180)
    const imgDrawW = naturalSize.width * scale
    const imgDrawH = naturalSize.height * scale
    ctx.drawImage(img, -imgDrawW / 2, -imgDrawH / 2, imgDrawW, imgDrawH)
    ctx.restore()
  }, [naturalSize.width, naturalSize.height, rotatedSize.width, rotatedSize.height, rotation, sourceUrl])

  const handleImageLoad = event => {
    const img = event.currentTarget
    const nextSize = { width: img.naturalWidth, height: img.naturalHeight }
    setNaturalSize(nextSize)
    setCrop(createDefaultCardCrop(nextSize.width, nextSize.height))
  }

  const applyRotation = delta => {
    const nextRot = normalizeRotation(rotation + delta)
    setRotation(nextRot)
    const nextDim = getRotatedDimensions(naturalSize.width, naturalSize.height, nextRot)
    setCrop(createDefaultCardCrop(nextDim.width, nextDim.height))
  }

  const handlePointerDown = (event, action) => {
    if (!stageRef.current) return
    event.preventDefault()
    event.stopPropagation()
    const rect = stageRef.current.getBoundingClientRect()
    dragRef.current = {
      action,
      startX: event.clientX,
      startY: event.clientY,
      stageWidth: Math.max(1, rect.width),
      stageHeight: Math.max(1, rect.height),
      startCrop: crop,
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handlePointerMove = event => {
    const drag = dragRef.current
    if (!drag) return
    const dx = (event.clientX - drag.startX) / drag.stageWidth
    const dy = (event.clientY - drag.startY) / drag.stageHeight
    if (drag.action === 'move') {
      setCrop(moveCropRect(drag.startCrop, dx, dy))
    } else {
      setCrop(resizeCropRect(drag.startCrop, drag.action, dx, dy, { lockAspect, containerAspect }))
    }
  }

  const handlePointerUp = () => {
    dragRef.current = null
  }

  const handleConfirm = async () => {
    if (!imgRef.current || !file || busy) return
    setBusy(true)
    try {
      const processed = await renderCroppedRotatedFile(imgRef.current, {
        rotation,
        crop,
        fileName: file.name,
      })
      onConfirm?.(processed)
    } catch (error) {
      toast.error(error?.message || 'Could not crop this photo')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal isOpen={isOpen && Boolean(file)} onClose={onCancel} title={title} size="lg">
      <div className="space-y-4 p-4 sm:p-5">
        <p className="text-xs text-text-secondary">
          Drag the frame over the card front or rotate sideways photos to remove busy backgrounds and glare before matching.
        </p>

        {/* Hidden source img for natural dimensions & high-res canvas export */}
        {sourceUrl && (
          <img
            ref={imgRef}
            src={sourceUrl}
            alt=""
            onLoad={handleImageLoad}
            className="hidden"
          />
        )}

        {/* Controls toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-bg-elevated/50 px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="btn-ghost px-2.5 py-1.5 text-xs"
              onClick={() => applyRotation(-90)}
              aria-label="Rotate left 90 degrees"
            >
              <RotateCcw size={13} aria-hidden="true" /> −90°
            </button>
            <button
              type="button"
              className="btn-ghost px-2.5 py-1.5 text-xs"
              onClick={() => applyRotation(90)}
              aria-label="Rotate right 90 degrees"
            >
              <RotateCw size={13} aria-hidden="true" /> +90°
            </button>
            <button
              type="button"
              className="btn-ghost px-2.5 py-1.5 text-xs"
              onClick={() => setCrop(createDefaultCardCrop(rotatedSize.width, rotatedSize.height))}
            >
              <Crop size={13} aria-hidden="true" /> Card frame
            </button>
            <button
              type="button"
              className="btn-ghost px-2.5 py-1.5 text-xs"
              onClick={() => setCrop(FULL_PHOTO_CROP)}
            >
              <Maximize2 size={13} aria-hidden="true" /> Full photo
            </button>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
            <Checkbox checked={lockAspect} onChange={event => setLockAspect(event.target.checked)} />
            <span>Lock card ratio (63:88)</span>
          </label>
        </div>

        {/* Interactive crop stage */}
        <div className="flex max-h-[54vh] min-h-[240px] items-center justify-center overflow-hidden rounded-2xl border border-border bg-black/80 p-3">
          {naturalSize.width > 0 ? (
            <div
              ref={stageRef}
              className="relative max-h-[50vh] max-w-full touch-none select-none"
              style={{ aspectRatio: `${rotatedSize.width} / ${rotatedSize.height}` }}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
            >
              <canvas
                ref={previewCanvasRef}
                className="block max-h-[50vh] max-w-full rounded-lg"
                style={{ width: '100%', height: '100%' }}
              />

              {/* Crop selection box with dimmed exterior mask */}
              <div
                role="application"
                aria-label="Card crop region — drag to move or drag corners to resize"
                onPointerDown={event => handlePointerDown(event, 'move')}
                className="absolute cursor-move rounded-lg border-2 border-yellow shadow-[0_0_0_9999px_rgba(0,0,0,0.58)]"
                style={{
                  left: `${crop.x * 100}%`,
                  top: `${crop.y * 100}%`,
                  width: `${crop.width * 100}%`,
                  height: `${crop.height * 100}%`,
                }}
              >
                {/* Rule-of-thirds / card guide crosshairs */}
                <span className="pointer-events-none absolute left-1.5 top-1.5 h-3.5 w-3.5 border-l-2 border-t-2 border-white" />
                <span className="pointer-events-none absolute right-1.5 top-1.5 h-3.5 w-3.5 border-r-2 border-t-2 border-white" />
                <span className="pointer-events-none absolute bottom-1.5 left-1.5 h-3.5 w-3.5 border-b-2 border-l-2 border-white" />
                <span className="pointer-events-none absolute bottom-1.5 right-1.5 h-3.5 w-3.5 border-b-2 border-r-2 border-white" />

                {HANDLES.map(handle => (
                  <button
                    key={handle.id}
                    type="button"
                    aria-label={handle.label}
                    onPointerDown={event => handlePointerDown(event, handle.id)}
                    className={`absolute h-4 w-4 rounded-full border-2 border-white bg-brand-red shadow ${handle.className}`}
                  />
                ))}
              </div>
            </div>
          ) : (
            <p className="text-xs text-text-muted">Loading photo preview…</p>
          )}
        </div>

        {/* Action buttons */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button type="button" className="btn-ghost text-xs" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <div className="flex flex-wrap items-center gap-2">
            {onUseOriginal && skipLabel && (
              <button
                type="button"
                className="btn-secondary text-xs"
                disabled={busy}
                onClick={() => onUseOriginal(file)}
              >
                {skipLabel}
              </button>
            )}
            <button
              type="button"
              className="btn-primary text-xs"
              disabled={busy || !naturalSize.width}
              onClick={handleConfirm}
            >
              <Check size={14} aria-hidden="true" /> {busy ? 'Preparing…' : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}

import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Move, Trash2, Upload, ZoomIn } from 'lucide-react'
import toast from 'react-hot-toast'
import { artworkTileLayoutStyles } from '../../utils/binderPlannerGrid'
import {
  processLocalArtworkFile,
  SOFT_ARTWORK_WARNING_BYTES,
  totalArtworkBytes,
} from '../../utils/binderLocalStore'
import Checkbox from '../ui/Checkbox'
import Modal from '../ui/Modal'

function formatBytes(bytes) {
  if (!bytes) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * 100% client-side Artwork Uploader & Framer for the Public Binder Planner.
 * Stores images only in the user's browser IndexedDB (never uploaded to server).
 */
export default function LocalArtworkModal({
  isOpen,
  onClose,
  planner,
  artworks = [],
  onAddArtwork,
  onDeleteArtwork,
  editingPlacement = null,
  onConfirmArtwork,
}) {
  const fileRef = useRef(null)
  const dragRef = useRef(null)

  const maxCols = Number(planner?.cols || 3)
  const maxRows = Number(planner?.rows || 3)

  const [selectedArtworkId, setSelectedArtworkId] = useState(editingPlacement?.artwork_id || '')
  const [spanSpread, setSpanSpread] = useState(Boolean(editingPlacement?.span_spread))
  const [spanCols, setSpanCols] = useState(Number(editingPlacement?.span_cols || 1))
  const [spanRows, setSpanRows] = useState(Number(editingPlacement?.span_rows || 1))
  const [zoom, setZoom] = useState(Number(editingPlacement?.zoom ?? 1))
  const [offsetX, setOffsetX] = useState(Number(editingPlacement?.offset_x ?? 0))
  const [offsetY, setOffsetY] = useState(Number(editingPlacement?.offset_y ?? 0))
  const [optimizeUpload, setOptimizeUpload] = useState(true)
  const [uploadName, setUploadName] = useState('')
  const [uploading, setUploading] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    setSelectedArtworkId(editingPlacement?.artwork_id || artworks[0]?.id || '')
    setSpanSpread(Boolean(editingPlacement?.span_spread))
    setSpanCols(Number(editingPlacement?.span_cols || 1))
    setSpanRows(Number(editingPlacement?.span_rows || 1))
    setZoom(Number(editingPlacement?.zoom ?? 1))
    setOffsetX(Number(editingPlacement?.offset_x ?? 0))
    setOffsetY(Number(editingPlacement?.offset_y ?? 0))
  }, [isOpen, editingPlacement])

  useEffect(() => {
    if (isOpen && !selectedArtworkId && artworks.length) {
      setSelectedArtworkId(artworks[0].id)
    }
  }, [isOpen, selectedArtworkId, artworks])

  const selectedArt = artworks.find(a => a.id === selectedArtworkId) || null
  const effectiveMaxCols = spanSpread ? maxCols * 2 : maxCols
  const clampedSpanCols = Math.min(effectiveMaxCols, Math.max(1, spanCols))
  const clampedSpanRows = Math.min(maxRows, Math.max(1, spanRows))
  const measuredRatio = selectedArt && selectedArt.height > 0 ? selectedArt.width / selectedArt.height : null

  const totalBytes = totalArtworkBytes(artworks)
  const overSoftLimit = totalBytes >= SOFT_ARTWORK_WARNING_BYTES

  const handleFileChange = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setUploading(true)
    try {
      const created = await processLocalArtworkFile(file, {
        name: uploadName,
        optimize: optimizeUpload,
      })
      onAddArtwork(created)
      setSelectedArtworkId(created.id)
      setUploadName('')
      toast.success(`Added "${created.name}" (${formatBytes(created.byte_size)}) to local browser library`)
    } catch (error) {
      toast.error(error?.message || 'Could not process image')
    } finally {
      setUploading(false)
    }
  }

  const artLayout = artworkTileLayoutStyles(
    {
      span_cols: clampedSpanCols,
      span_rows: clampedSpanRows,
      zoom,
      offset_x: offsetX,
      offset_y: offsetY,
      aspect_ratio: measuredRatio,
    },
    0,
    0,
    measuredRatio,
    { fullComposite: true },
  )

  const handlePointerDown = event => {
    if (!selectedArt) return
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      origX: offsetX,
      origY: offsetY,
      rect: event.currentTarget.getBoundingClientRect(),
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handlePointerMove = event => {
    const drag = dragRef.current
    if (!drag) return
    const dxPct = ((event.clientX - drag.startX) / Math.max(1, drag.rect.width)) * 100
    const dyPct = ((event.clientY - drag.startY) / Math.max(1, drag.rect.height)) * 100
    setOffsetX(Math.round(Math.max(-100, Math.min(100, drag.origX + dxPct)) * 10) / 10)
    setOffsetY(Math.round(Math.max(-100, Math.min(100, drag.origY + dyPct)) * 10) / 10)
  }

  const handlePointerUp = () => {
    dragRef.current = null
  }

  const handleConfirm = () => {
    if (!selectedArt) {
      toast.error('Upload or select an artwork first')
      return
    }
    onConfirmArtwork({
      ...(editingPlacement || {}),
      type: 'artwork',
      artwork_id: selectedArt.id,
      span_cols: clampedSpanCols,
      span_rows: clampedSpanRows,
      span_spread: spanSpread,
      zoom,
      offset_x: offsetX,
      offset_y: offsetY,
      aspect_ratio: measuredRatio,
    })
    onClose()
  }

  return (
    <Modal isOpen={isOpen} title={editingPlacement ? 'Edit Local Artwork Framing' : 'Local Binder Artwork'} onClose={onClose} size="lg">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-bg-elevated/40 px-3 py-2 text-xs">
          <span className="text-text-secondary">
            Stored temporarily in your browser only — <strong>never uploaded to the server</strong>. Export <code className="font-mono text-[11px] text-text-primary">.pokevault-binder.json</code> to keep your artwork permanently.
          </span>
          <span className="shrink-0 font-bold tabular-nums text-text-primary">
            {artworks.length} image{artworks.length === 1 ? '' : 's'} · {formatBytes(totalBytes)}
          </span>
        </div>

        {overSoftLimit && (
          <div role="status" className="flex items-start gap-2 rounded-xl border border-yellow/40 bg-yellow/10 p-3 text-xs text-yellow">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              Local artwork library exceeds 15 MB ({formatBytes(totalBytes)}). Large full-resolution images can make exported `.json` files big or slow down mobile browsers — consider enabling <b>Optimize (max 1200px)</b> or deleting unused images.
            </span>
          </div>
        )}

        {/* Upload controls */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-bg-card p-3">
          <input
            type="text"
            className="input h-9 min-w-[10rem] flex-1 py-0 text-xs"
            placeholder="Optional artwork name (e.g. Kanto Divider)…"
            value={uploadName}
            onChange={event => setUploadName(event.target.value)}
          />
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary" title="Resize to max 1200px WebP/JPEG to keep browser storage and .json exports compact. Uncheck for full original resolution.">
            <Checkbox checked={optimizeUpload} onChange={event => setOptimizeUpload(event.target.checked)} />
            <span>Optimize (max 1200px)</span>
          </label>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={handleFileChange} />
          <button type="button" className="btn-primary text-xs" disabled={uploading} onClick={() => fileRef.current?.click()}>
            <Upload size={13} aria-hidden="true" /> {uploading ? 'Processing…' : 'Add local image'}
          </button>
        </div>

        {/* Library thumbnails */}
        {artworks.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-bg-elevated/25 p-6 text-center text-xs text-text-muted">
            No local artworks yet. Click <b>Add local image</b> above to load a cover, divider, or multi-pocket spread illustration from your device.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="space-y-2 lg:col-span-5">
              <p className="text-xs font-bold text-text-primary">Browser Artwork Library</p>
              <div className="grid max-h-64 grid-cols-2 gap-2 overflow-y-auto pr-1">
                {artworks.map(art => {
                  const active = art.id === selectedArtworkId
                  return (
                    <div
                      key={art.id}
                      className={`group relative rounded-xl border p-1.5 transition-colors ${
                        active ? 'border-brand-red bg-brand-red/10' : 'border-border bg-bg-elevated/40 hover:bg-bg-elevated'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedArtworkId(art.id)}
                        className="w-full text-left"
                      >
                        <img src={art.data_url} alt={art.name} className="h-24 w-full rounded-lg bg-black/30 object-contain" />
                        <p className="mt-1 truncate text-[11px] font-semibold text-text-primary">{art.name}</p>
                        <p className="text-[10px] text-text-muted">
                          {art.width}×{art.height} · {formatBytes(art.byte_size)}
                        </p>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${art.name}`}
                        onClick={() => onDeleteArtwork(art.id)}
                        className="absolute right-2 top-2 grid size-6 place-items-center rounded-md bg-black/75 text-white opacity-0 transition-opacity group-hover:opacity-100 hover:bg-brand-red hover:text-brand-contrast"
                      >
                        <Trash2 size={11} aria-hidden="true" />
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Framing & Pocket Span Editor */}
            <div className="space-y-3 lg:col-span-7">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <label className="text-xs text-text-secondary">
                  Columns
                  <select className="select mt-1 w-full text-xs" value={clampedSpanCols} onChange={e => setSpanCols(Number(e.target.value))}>
                    {Array.from({ length: effectiveMaxCols }, (_, i) => i + 1).map(n => (
                      <option key={n} value={n}>{n} col{n > 1 ? 's' : ''}</option>
                    ))}
                  </select>
                </label>
                <label className="text-xs text-text-secondary">
                  Rows
                  <select className="select mt-1 w-full text-xs" value={clampedSpanRows} onChange={e => setSpanRows(Number(e.target.value))}>
                    {Array.from({ length: maxRows }, (_, i) => i + 1).map(n => (
                      <option key={n} value={n}>{n} row{n > 1 ? 's' : ''}</option>
                    ))}
                  </select>
                </label>
                <label className="col-span-2 flex cursor-pointer items-center gap-2 self-end rounded-lg border border-border bg-bg-elevated/40 px-2.5 py-2 text-xs text-text-secondary sm:col-span-1">
                  <Checkbox checked={spanSpread} onChange={e => setSpanSpread(e.target.checked)} />
                  <span>2-page spread</span>
                </label>
              </div>

              {selectedArt && (
                <div className="space-y-2">
                  <div
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                    className="relative mx-auto max-h-60 w-full cursor-grab overflow-hidden rounded-xl border border-border bg-slate-950 active:cursor-grabbing"
                    style={{ aspectRatio: `${(clampedSpanCols * 63) / (clampedSpanRows * 88)}` }}
                  >
                    <div style={artLayout.stageStyle}>
                      <div style={artLayout.transformStyle}>
                        <img src={selectedArt.data_url} alt={selectedArt.name} style={artLayout.imageStyle} draggable={false} />
                      </div>
                    </div>
                    {/* Pocket divider lines preview */}
                    <div
                      className="pointer-events-none absolute inset-0 grid"
                      style={{
                        gridTemplateColumns: `repeat(${clampedSpanCols}, minmax(0, 1fr))`,
                        gridTemplateRows: `repeat(${clampedSpanRows}, minmax(0, 1fr))`,
                      }}
                    >
                      {Array.from({ length: clampedSpanCols * clampedSpanRows }).map((_, idx) => (
                        <div key={idx} className="border border-white/25" />
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-text-secondary">
                    <label className="flex flex-1 items-center gap-2">
                      <ZoomIn size={13} aria-hidden="true" />
                      <span>Zoom ({Math.round(zoom * 100)}%)</span>
                      <input
                        type="range"
                        min="0.5"
                        max="3"
                        step="0.05"
                        value={zoom}
                        onChange={e => setZoom(Number(e.target.value))}
                        className="flex-1 accent-brand-red"
                      />
                    </label>
                    <button
                      type="button"
                      className="btn-ghost px-2 py-1 text-[11px]"
                      onClick={() => { setZoom(1); setOffsetX(0); setOffsetY(0) }}
                    >
                      <Move size={12} aria-hidden="true" /> Center
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <button type="button" className="btn-ghost text-xs" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary text-xs" disabled={!selectedArt} onClick={handleConfirm}>
            {editingPlacement ? 'Save framing' : `Place ${clampedSpanCols}×${clampedSpanRows} artwork`}
          </button>
        </div>
      </div>
    </Modal>
  )
}

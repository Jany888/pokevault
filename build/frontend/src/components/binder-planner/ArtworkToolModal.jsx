import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Folder, FolderOpen, Move, Trash2, Upload, ZoomIn } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  deleteBinderArtwork,
  getApiErrorMessage,
  getBinderArtworks,
  uploadBinderArtwork,
} from '../../api/client'
import { artworkTileLayoutStyles } from '../../utils/binderPlannerGrid'
import {
  extractArtworkGroups,
  filterArtworks,
  normalizeArtworkGroup,
} from '../../utils/binderArtworkGroups'
import Checkbox from '../ui/Checkbox'
import Modal from '../ui/Modal'
import ArtworkManagerModal from './ArtworkManagerModal'

export default function ArtworkToolModal({
  isOpen,
  onClose,
  planner,
  editingPlacement = null,
  onConfirmArtwork,
}) {
  const queryClient = useQueryClient()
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
  const [measuredRatio, setMeasuredRatio] = useState(Number(editingPlacement?.aspect_ratio || 0) || null)
  const [uploadName, setUploadName] = useState('')
  const [uploadGroup, setUploadGroup] = useState('')
  const [activeGroup, setActiveGroup] = useState('all')
  const [managerOpen, setManagerOpen] = useState(false)
  const groupListId = useId()

  useEffect(() => {
    if (!isOpen) return
    setSelectedArtworkId(editingPlacement?.artwork_id || '')
    setSpanSpread(Boolean(editingPlacement?.span_spread))
    setSpanCols(Number(editingPlacement?.span_cols || 1))
    setSpanRows(Number(editingPlacement?.span_rows || 1))
    setZoom(Number(editingPlacement?.zoom ?? 1))
    setOffsetX(Number(editingPlacement?.offset_x ?? 0))
    setOffsetY(Number(editingPlacement?.offset_y ?? 0))
    setMeasuredRatio(Number(editingPlacement?.aspect_ratio || 0) || null)
  }, [isOpen, editingPlacement])

  const { data: artworks = [], isLoading } = useQuery({
    queryKey: ['binder-planner-artworks'],
    queryFn: getBinderArtworks,
    enabled: isOpen,
  })

  useEffect(() => {
    if (isOpen && !selectedArtworkId && artworks.length) {
      setSelectedArtworkId(artworks[0].id)
    }
  }, [isOpen, selectedArtworkId, artworks])

  const uploadMutation = useMutation({
    mutationFn: payload => uploadBinderArtwork(payload),
    onSuccess: created => {
      queryClient.setQueryData(['binder-planner-artworks'], prev => [
        created,
        ...(Array.isArray(prev) ? prev.filter(item => item.id !== created.id) : []),
      ])
      queryClient.invalidateQueries({ queryKey: ['binder-planner-artworks'] })
      setSelectedArtworkId(created.id)
      setUploadName('')
      if (created.group) setActiveGroup(created.group)
      toast.success(`Artwork "${created.name}" uploaded to library`)
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  const artworkGroups = useMemo(() => extractArtworkGroups(artworks), [artworks])
  const effectiveGroup =
    activeGroup === 'all' || activeGroup === 'ungrouped' || artworkGroups.includes(activeGroup)
      ? activeGroup
      : 'all'
  const visibleArtworks = useMemo(
    () => filterArtworks(artworks, { group: effectiveGroup }),
    [artworks, effectiveGroup],
  )

  const deleteMutation = useMutation({
    mutationFn: deleteBinderArtwork,
    onSuccess: (_, removedId) => {
      queryClient.invalidateQueries({ queryKey: ['binder-planner-artworks'] })
      queryClient.invalidateQueries({ queryKey: ['binder-planner'] })
      if (selectedArtworkId === removedId) setSelectedArtworkId('')
      toast.success('Artwork removed from library')
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  const activeMaxCols = spanSpread ? maxCols * 2 : maxCols
  const effectiveCols = Math.max(1, Math.min(activeMaxCols, spanCols))
  const effectiveRows = Math.max(1, Math.min(maxRows, spanRows))

  const selectedArtwork = artworks.find(item => item.id === selectedArtworkId) || null
  const knownAspectRatio =
    (selectedArtwork?.width > 0 && selectedArtwork?.height > 0
      ? selectedArtwork.width / selectedArtwork.height
      : null) || measuredRatio || null

  const previewBoxRatio = (effectiveCols * 63) / (effectiveRows * 88)
  const PREVIEW_MAX_W = 380
  const PREVIEW_MAX_H = 264
  const previewW =
    previewBoxRatio >= PREVIEW_MAX_W / PREVIEW_MAX_H
      ? PREVIEW_MAX_W
      : Math.max(64, Math.round(PREVIEW_MAX_H * previewBoxRatio))
  const previewH =
    previewBoxRatio >= PREVIEW_MAX_W / PREVIEW_MAX_H
      ? Math.max(88, Math.round(PREVIEW_MAX_W / previewBoxRatio))
      : PREVIEW_MAX_H

  const previewLayout = artworkTileLayoutStyles(
    {
      span_cols: effectiveCols,
      span_rows: effectiveRows,
      zoom,
      offset_x: offsetX,
      offset_y: offsetY,
      aspect_ratio: knownAspectRatio,
    },
    0,
    0,
    knownAspectRatio,
    { fullComposite: true },
  )

  const applyPreset = (w, h, spread = false) => {
    setSpanSpread(spread)
    setSpanCols(Math.min(spread ? maxCols * 2 : maxCols, w))
    setSpanRows(Math.min(maxRows, h))
  }

  const startPan = event => {
    dragRef.current = { x: event.clientX, y: event.clientY, startX: offsetX, startY: offsetY }
    const onMove = moveEvent => {
      if (!dragRef.current) return
      const dx = (moveEvent.clientX - dragRef.current.x) * 0.25
      const dy = (moveEvent.clientY - dragRef.current.y) * 0.25
      setOffsetX(Math.max(-100, Math.min(100, Math.round((dragRef.current.startX + dx) * 10) / 10)))
      setOffsetY(Math.max(-100, Math.min(100, Math.round((dragRef.current.startY + dy) * 10) / 10)))
    }
    const onUp = () => {
      dragRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const handleApply = () => {
    if (!selectedArtworkId) return
    onConfirmArtwork({
      ...(editingPlacement || {}),
      type: 'artwork',
      artwork_id: selectedArtworkId,
      span_cols: effectiveCols,
      span_rows: effectiveRows,
      span_spread: spanSpread,
      zoom,
      offset_x: offsetX,
      offset_y: offsetY,
      ...(knownAspectRatio ? { aspect_ratio: Number(knownAspectRatio.toFixed(5)) } : {}),
    })
    onClose()
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={editingPlacement ? 'Edit Binder Artwork' : 'Add Binder Artwork'} size="xl">
      <div className="grid gap-5 p-4 sm:p-5 lg:grid-cols-[1.1fr_1.4fr]">
        {/* Left: Saved artwork library & upload */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-text-primary">Artwork Library</h3>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="btn-ghost px-2 py-1 text-xs"
                onClick={() => setManagerOpen(true)}
              >
                <FolderOpen size={13} aria-hidden="true" /> Manage
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={event => {
                  const file = event.target.files?.[0]
                  if (file) {
                    uploadMutation.mutate({
                      file,
                      name: uploadName.trim() || undefined,
                      group: uploadGroup.trim() || undefined,
                    })
                  }
                  event.target.value = ''
                }}
              />
              <button
                type="button"
                className="btn-secondary text-xs"
                disabled={uploadMutation.isPending}
                onClick={() => fileRef.current?.click()}
              >
                <Upload size={14} aria-hidden="true" /> {uploadMutation.isPending ? 'Uploading…' : 'Upload artwork'}
              </button>
            </div>
          </div>
          <datalist id={groupListId}>
            {artworkGroups.map(group => <option key={group} value={group} />)}
          </datalist>
          <div className="grid gap-1.5 sm:grid-cols-2">
            <input
              type="text"
              maxLength={120}
              aria-label="Artwork upload name"
              placeholder="Image name (optional)"
              className="input py-1 text-xs"
              value={uploadName}
              onChange={event => setUploadName(event.target.value)}
            />
            <input
              type="text"
              maxLength={60}
              list={groupListId}
              aria-label="Artwork upload group"
              placeholder="Group (optional)"
              className="input py-1 text-xs"
              value={uploadGroup}
              onChange={event => setUploadGroup(event.target.value)}
            />
          </div>
          <p className="text-xs text-text-muted">
            Uploaded artworks are saved in the database and can be reused with different sizes and crops in any binder.
          </p>
          {artworkGroups.length > 0 && (
            <div className="flex flex-wrap gap-1" role="group" aria-label="Filter artwork library by group">
              <button
                type="button"
                aria-pressed={effectiveGroup === 'all'}
                onClick={() => setActiveGroup('all')}
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                  effectiveGroup === 'all' ? 'border-brand-red bg-brand-red/15 text-brand-red' : 'border-border text-text-secondary hover:bg-bg-elevated'
                }`}
              >
                All ({artworks.length})
              </button>
              {artworkGroups.map(group => (
                <button
                  key={group}
                  type="button"
                  aria-pressed={effectiveGroup === group}
                  onClick={() => setActiveGroup(group)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    effectiveGroup === group ? 'border-brand-red bg-brand-red/15 text-brand-red' : 'border-border text-text-secondary hover:bg-bg-elevated'
                  }`}
                >
                  <Folder size={10} aria-hidden="true" /> {group}
                </button>
              ))}
              {artworks.some(item => !normalizeArtworkGroup(item.group)) && (
                <button
                  type="button"
                  aria-pressed={effectiveGroup === 'ungrouped'}
                  onClick={() => setActiveGroup('ungrouped')}
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    effectiveGroup === 'ungrouped' ? 'border-brand-red bg-brand-red/15 text-brand-red' : 'border-border text-text-secondary hover:bg-bg-elevated'
                  }`}
                >
                  Ungrouped
                </button>
              )}
            </div>
          )}

          {isLoading ? (
            <p className="py-6 text-center text-xs text-text-muted">Loading artwork library…</p>
          ) : !artworks.length ? (
            <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-text-muted">
              No artworks uploaded yet. Upload a PNG, JPEG, or WebP image to get started.
            </div>
          ) : (
            <div className="grid max-h-72 grid-cols-3 gap-2 overflow-y-auto pr-1">
              {visibleArtworks.map(art => {
                const active = art.id === selectedArtworkId
                return (
                  <div
                    key={art.id}
                    className={`group relative overflow-hidden rounded-xl border transition-colors ${
                      active ? 'border-brand-red ring-2 ring-brand-red/30' : 'border-border hover:border-text-muted'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedArtworkId(art.id)}
                      className="block aspect-[3/4] w-full bg-bg-elevated"
                    >
                      <img src={art.image_url} alt={art.name} className="h-full w-full object-cover" />
                    </button>
                    <p className="truncate bg-bg-card px-1.5 py-1 text-[10px] font-medium text-text-secondary" title={art.name}>
                      {art.name}
                    </p>
                    <button
                      type="button"
                      aria-label={`Delete artwork ${art.name}`}
                      onClick={() => deleteMutation.mutate(art.id)}
                      className="absolute right-1 top-1 grid size-6 place-items-center rounded-md bg-black/75 text-white opacity-0 transition-opacity hover:bg-brand-red hover:text-brand-contrast group-hover:opacity-100"
                    >
                      <Trash2 size={11} aria-hidden="true" />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Right: Size changer, 2-page spread toggle, Zoom & Pan crop preview */}
        <div className="space-y-4">
          <div className="space-y-2 rounded-xl border border-border bg-bg-elevated/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-text-primary">Card Grid Size</span>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                <Checkbox
                  checked={spanSpread}
                  onChange={event => {
                    const checked = event.target.checked
                    setSpanSpread(checked)
                    if (!checked && spanCols > maxCols) setSpanCols(maxCols)
                  }}
                />
                Span across 2 pages (up to {maxCols * 2}×{maxRows})
              </label>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button type="button" className="btn-ghost px-2 py-1 text-[11px]" onClick={() => applyPreset(1, 1, false)}>1×1</button>
              <button type="button" className="btn-ghost px-2 py-1 text-[11px]" onClick={() => applyPreset(1, 2, false)}>1×2</button>
              <button type="button" className="btn-ghost px-2 py-1 text-[11px]" onClick={() => applyPreset(2, 1, false)}>2×1</button>
              <button type="button" className="btn-ghost px-2 py-1 text-[11px]" onClick={() => applyPreset(2, 2, false)}>2×2</button>
              <button type="button" className="btn-ghost px-2 py-1 text-[11px]" onClick={() => applyPreset(maxCols, maxRows, false)}>
                Full Page ({maxCols}×{maxRows})
              </button>
              <button type="button" className="btn-ghost px-2 py-1 text-[11px]" onClick={() => applyPreset(maxCols * 2, maxRows, true)}>
                2-Page Spread ({maxCols * 2}×{maxRows})
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <label className="text-xs text-text-muted">
                Width (cards: 1–{activeMaxCols})
                <input
                  type="number"
                  min="1"
                  max={activeMaxCols}
                  className="input mt-1 w-full"
                  value={effectiveCols}
                  onChange={event => setSpanCols(Math.max(1, Math.min(activeMaxCols, Number(event.target.value) || 1)))}
                />
              </label>
              <label className="text-xs text-text-muted">
                Height (cards: 1–{maxRows})
                <input
                  type="number"
                  min="1"
                  max={maxRows}
                  className="input mt-1 w-full"
                  value={effectiveRows}
                  onChange={event => setSpanRows(Math.max(1, Math.min(maxRows, Number(event.target.value) || 1)))}
                />
              </label>
            </div>
          </div>

          {/* Interactive zoom & drag-to-pan preview */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-text-muted">
              <span className="inline-flex items-center gap-1"><Move size={13} aria-hidden="true" /> Drag or scroll preview to frame</span>
              <span className="inline-flex items-center gap-1"><ZoomIn size={13} aria-hidden="true" /> {Math.round(zoom * 100)}%</span>
            </div>
            <div className="flex justify-center rounded-xl border border-border bg-black/40 p-3">
              <div
                data-testid="artwork-crop-preview"
                onPointerDown={selectedArtwork ? startPan : undefined}
                onWheel={selectedArtwork ? event => {
                  event.preventDefault()
                  const delta = event.deltaY < 0 ? 0.08 : -0.08
                  setZoom(prev => Math.max(0.2, Math.min(4, Math.round((prev + delta) * 100) / 100)))
                } : undefined}
                className="relative overflow-hidden border border-white/30 bg-slate-950 shadow-lg cursor-grab active:cursor-grabbing"
                style={{
                  width: `${previewW}px`,
                  height: `${previewH}px`,
                  borderRadius: effectiveCols === 1 && effectiveRows === 1 ? '4.76% / 3.41%' : '10px',
                }}
              >
                {selectedArtwork ? (
                  <div style={previewLayout.stageStyle}>
                    <div style={previewLayout.transformStyle}>
                      <img
                        src={selectedArtwork.image_url}
                        alt={selectedArtwork.name}
                        draggable={false}
                        style={previewLayout.imageStyle}
                        onLoad={event => {
                          const img = event.currentTarget
                          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                            setMeasuredRatio(img.naturalWidth / img.naturalHeight)
                          }
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-xs text-text-muted">
                    Select or upload an artwork
                  </div>
                )}
                {/* Card-shaped tile cut/pocket grid overlay */}
                <div
                  className="pointer-events-none absolute inset-0 grid"
                  style={{
                    gridTemplateColumns: `repeat(${effectiveCols}, 1fr)`,
                    gridTemplateRows: `repeat(${effectiveRows}, 1fr)`,
                  }}
                >
                  {Array.from({ length: effectiveCols * effectiveRows }).map((_, idx) => (
                    <div
                      key={idx}
                      className="border border-white/40"
                      style={{ borderRadius: '4.76% / 3.41%' }}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-3">
              <label className="text-[11px] text-text-muted">
                Zoom ({Math.round(zoom * 100)}%)
                <input
                  type="range"
                  aria-label="Artwork zoom"
                  min="0.2"
                  max="4"
                  step="0.05"
                  value={zoom}
                  onChange={event => setZoom(Number(event.target.value))}
                  className="mt-1 w-full accent-brand-red"
                />
              </label>
              <label className="text-[11px] text-text-muted">
                Horizontal ({offsetX}%)
                <input
                  type="range"
                  aria-label="Artwork horizontal offset"
                  min="-100"
                  max="100"
                  step="1"
                  value={offsetX}
                  onChange={event => setOffsetX(Number(event.target.value))}
                  className="mt-1 w-full accent-brand-red"
                />
              </label>
              <label className="text-[11px] text-text-muted">
                Vertical ({offsetY}%)
                <input
                  type="range"
                  aria-label="Artwork vertical offset"
                  min="-100"
                  max="100"
                  step="1"
                  value={offsetY}
                  onChange={event => setOffsetY(Number(event.target.value))}
                  className="mt-1 w-full accent-brand-red"
                />
              </label>
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
            <button type="button" className="btn-ghost" onClick={() => { setZoom(1); setOffsetX(0); setOffsetY(0) }}>
              Reset crop
            </button>
            <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
            <button type="button" className="btn-primary" disabled={!selectedArtworkId} onClick={handleApply}>
              {editingPlacement ? 'Save artwork changes' : 'Select & place in binder'}
            </button>
          </div>
        </div>
      </div>
      <ArtworkManagerModal
        isOpen={managerOpen}
        onClose={() => setManagerOpen(false)}
        selectedArtworkId={selectedArtworkId}
        onSelectArtwork={art => setSelectedArtworkId(art.id)}
      />
    </Modal>
  )
}

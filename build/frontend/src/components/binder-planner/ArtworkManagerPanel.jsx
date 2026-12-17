import { useId, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Folder, Pencil, Search, Trash2, Upload, X, ZoomIn } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  deleteBinderArtwork,
  getApiErrorMessage,
  getBinderArtworks,
  updateBinderArtwork,
  uploadBinderArtwork,
} from '../../api/client'
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext'
import { useDetailSequence } from '../../hooks/useDetailSequence'
import {
  extractArtworkGroups,
  filterArtworks,
  normalizeArtworkGroup,
} from '../../utils/binderArtworkGroups'
import ImageZoomOverlay from '../ImageZoomOverlay'

export default function ArtworkManagerPanel({
  compact = false,
  onSelectArtwork = null,
  selectedArtworkId = '',
}) {
  const queryClient = useQueryClient()
  const confirmDialog = useConfirmDialog()
  const fileInputRef = useRef(null)
  const groupDatalistId = useId()

  const [uploadName, setUploadName] = useState('')
  const [uploadGroup, setUploadGroup] = useState('')
  const [activeGroup, setActiveGroup] = useState('all')
  const [search, setSearch] = useState('')
  const [editingId, setEditingId] = useState(null)
  const [editName, setEditName] = useState('')
  const [editGroup, setEditGroup] = useState('')

  const { data: artworks = [], isLoading } = useQuery({
    queryKey: ['binder-planner-artworks'],
    queryFn: getBinderArtworks,
  })

  const groups = useMemo(() => extractArtworkGroups(artworks), [artworks])
  const ungroupedCount = useMemo(
    () => artworks.filter(item => !normalizeArtworkGroup(item.group)).length,
    [artworks],
  )
  const effectiveGroup =
    activeGroup === 'all' || activeGroup === 'ungrouped' || groups.includes(activeGroup)
      ? activeGroup
      : 'all'
  const filtered = useMemo(
    () => filterArtworks(artworks, { group: effectiveGroup, query: search }),
    [artworks, effectiveGroup, search],
  )
  const previewSequence = useDetailSequence(filtered, item => String(item.id), `${effectiveGroup}:${search}`)

  const uploadMutation = useMutation({
    mutationFn: payload => uploadBinderArtwork(payload),
    onSuccess: created => {
      queryClient.setQueryData(['binder-planner-artworks'], prev => [
        created,
        ...(Array.isArray(prev) ? prev.filter(item => item.id !== created.id) : []),
      ])
      queryClient.invalidateQueries({ queryKey: ['binder-planner-artworks'] })
      setUploadName('')
      if (created.group) setActiveGroup(created.group)
      toast.success(`Uploaded "${created.name}"`)
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  const updateMutation = useMutation({
    mutationFn: ({ id, name, group }) => updateBinderArtwork(id, { name, group }),
    onSuccess: updated => {
      queryClient.setQueryData(['binder-planner-artworks'], prev =>
        Array.isArray(prev) ? prev.map(item => (item.id === updated.id ? updated : item)) : [updated],
      )
      queryClient.invalidateQueries({ queryKey: ['binder-planner-artworks'] })
      setEditingId(null)
      toast.success(`Saved "${updated.name}"`)
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  const deleteMutation = useMutation({
    mutationFn: deleteBinderArtwork,
    onSuccess: (_, removedId) => {
      queryClient.setQueryData(['binder-planner-artworks'], prev =>
        Array.isArray(prev) ? prev.filter(item => item.id !== removedId) : [],
      )
      queryClient.invalidateQueries({ queryKey: ['binder-planner-artworks'] })
      queryClient.invalidateQueries({ queryKey: ['binder-planner'] })
      if (editingId === removedId) setEditingId(null)
      toast.success('Artwork removed from library')
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  const startEditing = art => {
    setEditingId(art.id)
    setEditName(art.name || '')
    setEditGroup(art.group || '')
  }

  const handleSaveEdit = art => {
    const trimmed = editName.trim()
    if (!trimmed) {
      toast.error('Artwork name cannot be empty')
      return
    }
    updateMutation.mutate({
      id: art.id,
      name: trimmed,
      group: editGroup.trim() || null,
    })
  }

  const handleDelete = async art => {
    const confirmed = await confirmDialog({
      title: 'Delete artwork',
      message: `Remove "${art.name}" from the artwork library? Any binder covers or pocket placements using it will be cleared.`,
      confirmLabel: 'Delete artwork',
      destructive: true,
    })
    if (confirmed) deleteMutation.mutate(art.id)
  }

  return (
    <div className="space-y-4">
      <datalist id={groupDatalistId}>
        {groups.map(group => (
          <option key={group} value={group} />
        ))}
      </datalist>

      {/* Upload bar with optional Name & Group */}
      <div className="space-y-2 rounded-xl border border-border bg-bg-elevated/60 p-3">
        <p className="text-xs font-semibold text-text-primary">Upload new artwork</p>
        <div className="grid gap-2 sm:grid-cols-[1.2fr_1fr_auto]">
          <input
            type="text"
            maxLength={120}
            aria-label="New artwork name"
            placeholder="Artwork name (optional, defaults to filename)"
            className="input py-1.5 text-xs"
            value={uploadName}
            onChange={event => setUploadName(event.target.value)}
          />
          <input
            type="text"
            maxLength={60}
            list={groupDatalistId}
            aria-label="New artwork group"
            placeholder="Group / folder (e.g. Covers, Gen 1)"
            className="input py-1.5 text-xs"
            value={uploadGroup}
            onChange={event => setUploadGroup(event.target.value)}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/*"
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
            className="btn-primary whitespace-nowrap py-1.5 text-xs"
            disabled={uploadMutation.isPending}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={13} aria-hidden="true" />
            {uploadMutation.isPending ? 'Uploading…' : 'Upload image'}
          </button>
        </div>
      </div>

      {/* Search & Group filter tabs */}
      <div className="space-y-2">
        <div className="relative">
          <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="search"
            aria-label="Filter artworks by name or group"
            placeholder="Filter artworks by name or group…"
            className="input w-full py-1.5 pl-8 text-xs"
            value={search}
            onChange={event => setSearch(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter artworks by group">
          <button
            type="button"
            aria-pressed={effectiveGroup === 'all'}
            onClick={() => setActiveGroup('all')}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              effectiveGroup === 'all'
                ? 'border-brand-red bg-brand-red/15 text-brand-red'
                : 'border-border bg-bg-card text-text-secondary hover:bg-bg-elevated'
            }`}
          >
            All ({artworks.length})
          </button>
          {groups.map(group => {
            const count = artworks.filter(item => normalizeArtworkGroup(item.group) === group).length
            return (
              <button
                key={group}
                type="button"
                aria-pressed={effectiveGroup === group}
                onClick={() => setActiveGroup(group)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  effectiveGroup === group
                    ? 'border-brand-red bg-brand-red/15 text-brand-red'
                    : 'border-border bg-bg-card text-text-secondary hover:bg-bg-elevated'
                }`}
              >
                <Folder size={11} aria-hidden="true" />
                {group} ({count})
              </button>
            )
          })}
          {ungroupedCount > 0 && groups.length > 0 && (
            <button
              type="button"
              aria-pressed={effectiveGroup === 'ungrouped'}
              onClick={() => setActiveGroup('ungrouped')}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                effectiveGroup === 'ungrouped'
                  ? 'border-brand-red bg-brand-red/15 text-brand-red'
                  : 'border-border bg-bg-card text-text-secondary hover:bg-bg-elevated'
              }`}
            >
              Ungrouped ({ungroupedCount})
            </button>
          )}
        </div>
      </div>

      {/* Artwork grid */}
      {isLoading ? (
        <p className="py-6 text-center text-xs text-text-muted">Loading artworks…</p>
      ) : !artworks.length ? (
        <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-text-muted">
          No binder artworks uploaded yet. Upload an image above to build your library.
        </div>
      ) : !filtered.length ? (
        <p className="py-6 text-center text-xs text-text-muted">No artworks match the current filter.</p>
      ) : (
        <div className={`grid gap-3 ${compact ? 'max-h-[60vh] grid-cols-2 overflow-y-auto pr-1 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'}`}>
          {filtered.map(art => {
            const isEditing = editingId === art.id
            const isSelected = Boolean(selectedArtworkId && selectedArtworkId === art.id)
            const artGroup = normalizeArtworkGroup(art.group)
            return (
              <div
                key={art.id}
                className={`flex flex-col overflow-hidden rounded-xl border bg-bg-card transition-colors ${
                  isSelected ? 'border-brand-red ring-2 ring-brand-red/25' : 'border-border'
                }`}
              >
                <button
                  type="button"
                  data-artwork-tile-media
                  aria-label={`Preview artwork ${art.name}`}
                  onClick={() => previewSequence.open(art)}
                  className="group relative block aspect-[3/4] w-full shrink-0 cursor-zoom-in overflow-hidden bg-bg-elevated focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-red"
                >
                  <img
                    src={art.image_url}
                    alt={art.name}
                    loading="lazy"
                    className="absolute inset-0 h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                  />
                  {artGroup && (
                    <span className="pointer-events-none absolute left-1.5 top-1.5 inline-flex max-w-[85%] items-center gap-1 truncate rounded-full border border-border bg-bg-card/90 px-2 py-0.5 text-[10px] font-semibold text-text-primary shadow-sm">
                      <Folder size={10} className="shrink-0 text-brand-red" aria-hidden="true" />
                      <span className="truncate">{artGroup}</span>
                    </span>
                  )}
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute bottom-1.5 right-1.5 inline-flex items-center justify-center rounded-md bg-bg-card/85 p-1 text-text-secondary opacity-80 shadow-sm transition-opacity group-hover:opacity-100"
                  >
                    <ZoomIn size={13} />
                  </span>
                </button>

                <div className="flex flex-1 flex-col gap-2 p-2.5">
                  {isEditing ? (
                    <div className="space-y-2">
                      <input
                        type="text"
                        maxLength={120}
                        aria-label={`Edit name for ${art.name}`}
                        className="input w-full py-1 text-xs"
                        value={editName}
                        onChange={event => setEditName(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Enter') handleSaveEdit(art)
                          else if (event.key === 'Escape') setEditingId(null)
                        }}
                      />
                      <input
                        type="text"
                        maxLength={60}
                        list={groupDatalistId}
                        aria-label={`Edit group for ${art.name}`}
                        placeholder="Group (leave blank for Ungrouped)"
                        className="input w-full py-1 text-xs"
                        value={editGroup}
                        onChange={event => setEditGroup(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Enter') handleSaveEdit(art)
                          else if (event.key === 'Escape') setEditingId(null)
                        }}
                      />
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          className="btn-ghost px-2 py-1 text-[11px]"
                          onClick={() => setEditingId(null)}
                        >
                          <X size={12} aria-hidden="true" /> Cancel
                        </button>
                        <button
                          type="button"
                          className="btn-primary px-2.5 py-1 text-[11px]"
                          disabled={updateMutation.isPending}
                          onClick={() => handleSaveEdit(art)}
                        >
                          <Check size={12} aria-hidden="true" /> Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-text-primary" title={art.name}>
                          {art.name}
                        </p>
                        <p className="text-[10px] text-text-muted">
                          {art.width && art.height ? `${art.width}×${art.height}` : 'Image'}
                          {artGroup ? ` · ${artGroup}` : ' · Ungrouped'}
                        </p>
                      </div>
                      <div className="mt-auto flex flex-wrap items-center justify-end gap-1 pt-1">
                        {onSelectArtwork && (
                          <button
                            type="button"
                            className="btn-secondary mr-auto px-2 py-1 text-[11px]"
                            onClick={() => onSelectArtwork(art)}
                          >
                            {isSelected ? 'Selected' : 'Use'}
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`Edit artwork ${art.name}`}
                          className="btn-ghost px-2 py-1 text-[11px]"
                          onClick={() => startEditing(art)}
                        >
                          <Pencil size={12} aria-hidden="true" /> Edit
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete artwork ${art.name}`}
                          className="btn-ghost px-2 py-1 text-[11px] text-brand-red"
                          disabled={deleteMutation.isPending}
                          onClick={() => handleDelete(art)}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
      {previewSequence.selected && (
        <ImageZoomOverlay
          src={previewSequence.selected.image_url}
          alt={previewSequence.selected.name}
          onClose={previewSequence.close}
          navigation={previewSequence.navigation}
          caption={(
            <div className="space-y-0.5 text-center">
              <p className="text-sm font-bold text-text-primary">{previewSequence.selected.name}</p>
              <p className="text-xs text-text-muted">
                {[
                  normalizeArtworkGroup(previewSequence.selected.group) || 'Ungrouped',
                  previewSequence.selected.width && previewSequence.selected.height
                    ? `${previewSequence.selected.width}×${previewSequence.selected.height}`
                    : '',
                ].filter(Boolean).join(' · ')}
              </p>
            </div>
          )}
        />
      )}
    </div>
  )
}

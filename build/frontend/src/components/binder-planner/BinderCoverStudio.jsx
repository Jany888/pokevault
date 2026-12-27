import { useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Check,
  Download,
  FolderOpen,
  Image as ImageIcon,
  Move,
  Printer,
  RotateCcw,
  Search,
  Sparkles,
  Tag,
  X,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { getOfficialCollections } from '../../api/client'
import { resolveSetImageUrl } from '../../utils/imageUrl'
import {
  downloadBinderCoverPdf,
  getDefaultCoverPhysicalSizeMm,
  planCoverPdfTiles,
} from '../../utils/binderArtworkPdf'
import {
  loadDefaultCoverLogoSize,
  saveDefaultCoverLogoSize,
} from '../../utils/binderLocalStore'
import Checkbox from '../ui/Checkbox'
import SegmentedControl from '../ui/SegmentedControl'
import BinderCoverVisual from './BinderCoverVisual'

const defaultResolveArtworkUrl = id => (
  id ? `/api/binder-planner/artworks/${encodeURIComponent(id)}/image` : null
)

/**
 * Unified visual Front Cover studio shared by Admin and Public Binder Planners:
 * - Visual cover artwork thumbnail picker (replaces text-only dropdowns)
 * - Cover artwork zoom out / zoom in & drag/slider positioning
 * - Official Collection logo picker, resizer, drag/slider positioning & saved default size
 * - Print-ready Front Cover PDF export for painting (Full Color / Light Trace / Outline Trace, Fit or 1:1 Tiled)
 */
export default function BinderCoverStudio({
  planner,
  artworks = [],
  resolveArtworkUrl = defaultResolveArtworkUrl,
  onChange,
  onCreateCoverLogo,
  onManageArtworks,
  uploadSlot = null,
  showExportPdf = true,
  compact = false,
}) {
  const [studioTab, setStudioTab] = useState('artwork')
  const [artworkQuery, setArtworkQuery] = useState('')
  const [collectionQuery, setCollectionQuery] = useState('')
  const [dragTarget, setDragTarget] = useState('artwork')
  const [dragging, setDragging] = useState(false)
  const [defaultLogoSize, setDefaultLogoSize] = useState(() => loadDefaultCoverLogoSize())

  // Cover PDF painting export controls
  const [pdfOpen, setPdfOpen] = useState(false)
  const [pdfPaper, setPdfPaper] = useState('a4')
  const [pdfScaleMode, setPdfScaleMode] = useState('actual')
  const [pdfOrientation, setPdfOrientation] = useState('auto')
  const [pdfOverlap, setPdfOverlap] = useState(true)
  const [pdfPaintStyle, setPdfPaintStyle] = useState('color')
  const [pdfCutLines, setPdfCutLines] = useState(true)
  const defaultPhysical = useMemo(
    () => getDefaultCoverPhysicalSizeMm(planner?.cols || 3, planner?.rows || 3),
    [planner?.cols, planner?.rows],
  )
  const [customWidthMm, setCustomWidthMm] = useState(null)
  const [customHeightMm, setCustomHeightMm] = useState(null)
  const [pdfBusy, setPdfBusy] = useState(false)

  const previewRef = useRef(null)
  const dragStateRef = useRef(null)

  const { data: officialSets = [], isLoading: loadingSets } = useQuery({
    queryKey: ['binder-cover-official-collections'],
    queryFn: () => getOfficialCollections({ lang: 'en', include_checklist: false }),
    staleTime: 5 * 60_000,
    retry: false,
  })

  const cols = Math.max(1, Number(planner?.cols) || 3)
  const rows = Math.max(1, Number(planner?.rows) || 3)
  const coverAspect = `${(cols * 68) / (rows * 97)}`

  const coverArtworkId = planner?.cover_artwork_id || ''
  const coverZoom = Math.max(0.2, Math.min(5, Number(planner?.cover_zoom ?? 1)))
  const coverOffsetX = Math.max(-100, Math.min(100, Number(planner?.cover_offset_x ?? 0)))
  const coverOffsetY = Math.max(-100, Math.min(100, Number(planner?.cover_offset_y ?? 0)))

  const coverLogoSetId = planner?.cover_logo_set_id || ''
  const coverLogoUrl = planner?.cover_logo_url || ''
  const coverLogoSize = Math.max(10, Math.min(100, Number(planner?.cover_logo_size ?? defaultLogoSize)))
  const coverLogoX = Math.max(-50, Math.min(50, Number(planner?.cover_logo_x ?? 0)))
  const coverLogoY = Math.max(-50, Math.min(50, Number(planner?.cover_logo_y ?? 0)))

  const effectiveDragTarget = useMemo(() => {
    if (coverArtworkId && coverLogoUrl) return dragTarget
    if (coverLogoUrl) return 'logo'
    if (coverArtworkId) return 'artwork'
    return null
  }, [coverArtworkId, coverLogoUrl, dragTarget])

  const filteredArtworks = useMemo(() => {
    const q = artworkQuery.trim().toLowerCase()
    if (!q) return artworks
    return artworks.filter(art => `${art.name || ''} ${art.group || ''}`.toLowerCase().includes(q))
  }, [artworks, artworkQuery])

  const filteredSets = useMemo(() => {
    const q = collectionQuery.trim().toLowerCase()
    const list = (officialSets || []).filter(item => Boolean(item?.id))
    if (!q) return list.slice(0, 60)
    return list
      .filter(item => `${item.name || ''} ${item.series || ''} ${item.abbreviation || ''} ${item.tcg_set_id || ''}`.toLowerCase().includes(q))
      .slice(0, 60)
  }, [officialSets, collectionQuery])

  const activeCoverWidthMm = customWidthMm ?? defaultPhysical.widthMm
  const activeCoverHeightMm = customHeightMm ?? defaultPhysical.heightMm
  const pdfPlan = useMemo(
    () => planCoverPdfTiles(activeCoverWidthMm, activeCoverHeightMm, pdfPaper, pdfScaleMode, {
      orientation: pdfOrientation,
      overlapMm: pdfOverlap ? 5 : 0,
    }),
    [activeCoverWidthMm, activeCoverHeightMm, pdfPaper, pdfScaleMode, pdfOrientation, pdfOverlap],
  )
  const pdfOrientationLabel = pdfPlan.orientation === 'landscape' ? 'Landscape' : 'Portrait'

  const handlePointerDown = event => {
    if (!effectiveDragTarget || event.button !== 0) return
    const rect = previewRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    event.preventDefault()
    dragStateRef.current = {
      target: effectiveDragTarget,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      rectW: rect.width,
      rectH: rect.height,
      origX: effectiveDragTarget === 'logo' ? coverLogoX : coverOffsetX,
      origY: effectiveDragTarget === 'logo' ? coverLogoY : coverOffsetY,
    }
    setDragging(true)
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handlePointerMove = event => {
    const drag = dragStateRef.current
    if (!drag) return
    const dxPct = ((event.clientX - drag.startX) / drag.rectW) * 100
    const dyPct = ((event.clientY - drag.startY) / drag.rectH) * 100
    if (drag.target === 'logo') {
      onChange?.({
        cover_logo_x: Math.round(Math.max(-50, Math.min(50, drag.origX + dxPct))),
        cover_logo_y: Math.round(Math.max(-50, Math.min(50, drag.origY + dyPct))),
      })
    } else {
      onChange?.({
        cover_offset_x: Math.round(Math.max(-100, Math.min(100, drag.origX + dxPct))),
        cover_offset_y: Math.round(Math.max(-100, Math.min(100, drag.origY + dyPct))),
      })
    }
  }

  const handlePointerUp = event => {
    if (!dragStateRef.current) return
    dragStateRef.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const handleSelectCollectionLogo = setItem => {
    if (!setItem) {
      onChange?.({
        cover_logo_set_id: null,
        cover_logo_url: null,
      })
      return
    }
    const url = resolveSetImageUrl(setItem, 'logo')
    const savedDefault = loadDefaultCoverLogoSize()
    setDefaultLogoSize(savedDefault)
    onChange?.({
      cover_logo_set_id: String(setItem.id),
      cover_logo_url: url,
      // Apply the user's saved default size when adding a collection logo so every binder matches.
      cover_logo_size: savedDefault,
      ...(!coverLogoUrl ? { cover_logo_x: 0, cover_logo_y: coverArtworkId ? -28 : 0 } : {}),
    })
    setDragTarget('logo')
  }

  const handleExportCoverPdf = async () => {
    setPdfBusy(true)
    try {
      const res = await downloadBinderCoverPdf({
        planner,
        paper: pdfPaper,
        scaleMode: pdfScaleMode,
        orientation: pdfOrientation,
        overlapMm: pdfOverlap ? 5 : 0,
        coverWidthMm: activeCoverWidthMm,
        coverHeightMm: activeCoverHeightMm,
        paintStyle: pdfPaintStyle,
        cutLines: pdfCutLines,
        resolveArtworkUrl,
      })
      const orient = res.orientation === 'landscape' ? 'Landscape' : 'Portrait'
      toast.success(`Exported cover PDF (${res.pages} ${orient} page${res.pages === 1 ? '' : 's'} · ${res.widthMm}×${res.heightMm} mm)`)
    } catch (err) {
      toast.error(err?.message || 'Could not export cover PDF')
    } finally {
      setPdfBusy(false)
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-border bg-bg-elevated/40 p-3.5" data-testid="binder-cover-studio">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold text-text-primary">Front Cover Artwork & Collection Logo</h3>
          <p className="text-[11px] text-text-muted">
            Preview artworks, zoom out or drag to position, add a Collection logo, or export a painting PDF.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onCreateCoverLogo && (
            <button
              type="button"
              className="btn-ghost-sm text-xs text-brand-red"
              onClick={onCreateCoverLogo}
            >
              <Sparkles size={13} aria-hidden="true" /> Create cover logo
            </button>
          )}
          {onManageArtworks && (
            <button
              type="button"
              className="btn-ghost-sm text-xs"
              onClick={onManageArtworks}
            >
              <FolderOpen size={13} aria-hidden="true" /> Manage artworks
            </button>
          )}
        </div>
      </div>

      {/* Main 2-column cover studio */}
      <div className={`grid gap-4 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)]'}`}>
        {/* Live Draggable Front Cover Preview */}
        <div className="flex flex-col items-center gap-2">
          <div
            ref={previewRef}
            data-testid="binder-cover-live-preview"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className={`binder-cover-surface relative flex w-full max-w-[210px] flex-col items-center justify-center overflow-hidden rounded-xl border border-white/15 p-3 text-center text-white shadow-lg ${
              effectiveDragTarget ? (dragging ? 'cursor-grabbing select-none' : 'cursor-grab') : ''
            }`}
            style={{
              backgroundColor: planner?.outer_color || '#1e293b',
              aspectRatio: coverAspect,
            }}
          >
            <BinderCoverVisual
              planner={planner}
              resolveArtworkUrl={resolveArtworkUrl}
              interactiveTarget={effectiveDragTarget}
              subtitle=""
            />
          </div>

          {coverArtworkId && coverLogoUrl ? (
            <div className="inline-flex items-center rounded-lg border border-border bg-bg p-0.5 text-[11px]" role="group" aria-label="Drag target on cover preview">
              <button
                type="button"
                aria-pressed={effectiveDragTarget === 'artwork'}
                onClick={() => setDragTarget('artwork')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold ${
                  effectiveDragTarget === 'artwork' ? 'bg-brand-red text-brand-contrast' : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                <Move size={11} aria-hidden="true" /> Artwork
              </button>
              <button
                type="button"
                aria-pressed={effectiveDragTarget === 'logo'}
                onClick={() => setDragTarget('logo')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold ${
                  effectiveDragTarget === 'logo' ? 'bg-brand-red text-brand-contrast' : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                <Move size={11} aria-hidden="true" /> Logo
              </button>
            </div>
          ) : effectiveDragTarget ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-text-muted">
              <Move size={11} aria-hidden="true" /> Drag preview to position
            </span>
          ) : (
            <span className="text-[11px] text-text-muted">Solid cover preview</span>
          )}

          {showExportPdf && (
            <button
              type="button"
              className="btn-secondary-sm w-full max-w-[210px] justify-center text-xs"
              onClick={() => setPdfOpen(prev => !prev)}
            >
              <Printer size={13} aria-hidden="true" />
              {pdfOpen ? 'Hide Cover PDF' : 'Export Cover PDF'}
            </button>
          )}
        </div>

        {/* Picker & Framing Controls */}
        <div className="min-w-0 space-y-3">
          <SegmentedControl
            size="sm"
            ariaLabel="Cover customization layer"
            value={studioTab}
            onChange={next => {
              setStudioTab(next)
              if (next === 'logo' && coverLogoUrl) setDragTarget('logo')
              if (next === 'artwork' && coverArtworkId) setDragTarget('artwork')
            }}
            options={[
              { value: 'artwork', label: `Cover Artwork (${artworks.length})`, icon: ImageIcon },
              { value: 'logo', label: coverLogoUrl ? 'Collection Logo ✓' : 'Collection Logo', icon: Tag },
            ]}
          />

          {studioTab === 'artwork' && (
            <div className="space-y-3">
              {artworks.length > 4 && (
                <label className="relative block">
                  <Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-text-muted" aria-hidden="true" />
                  <input
                    type="text"
                    aria-label="Filter cover artworks"
                    placeholder="Search artworks…"
                    value={artworkQuery}
                    onChange={e => setArtworkQuery(e.target.value)}
                    className="input-sm w-full pl-8 text-xs"
                  />
                </label>
              )}

              {/* Visual Thumbnail Picker Grid */}
              <div
                className="grid max-h-48 grid-cols-3 gap-2 overflow-y-auto pr-1 sm:grid-cols-4"
                role="listbox"
                aria-label="Front cover artwork thumbnails"
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={!coverArtworkId}
                  onClick={() => onChange?.({ cover_artwork_id: null, cover_zoom: 1, cover_offset_x: 0, cover_offset_y: 0 })}
                  className={`flex flex-col items-center justify-center gap-1 rounded-xl border p-2 text-center transition-colors ${
                    !coverArtworkId
                      ? 'border-brand-red bg-brand-red/15 text-text-primary'
                      : 'border-border bg-bg-card text-text-secondary hover:border-brand-red/50'
                  }`}
                >
                  <span
                    className="grid h-14 w-11 place-items-center rounded-md border border-white/15"
                    style={{ backgroundColor: planner?.outer_color || '#1e293b' }}
                  >
                    <X size={14} className="text-white/60" aria-hidden="true" />
                  </span>
                  <span className="w-full truncate text-[10px] font-semibold">None</span>
                </button>

                {filteredArtworks.map(art => {
                  const selected = String(coverArtworkId) === String(art.id)
                  const thumbUrl = resolveArtworkUrl(art.id)
                  return (
                    <button
                      key={art.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      title={art.group ? `${art.name} (${art.group})` : art.name}
                      onClick={() => {
                        onChange?.({
                          cover_artwork_id: art.id,
                          ...(selected ? {} : { cover_zoom: 1, cover_offset_x: 0, cover_offset_y: 0 }),
                        })
                        setDragTarget('artwork')
                      }}
                      className={`group relative flex flex-col items-center gap-1 rounded-xl border p-1.5 text-center transition-colors ${
                        selected
                          ? 'border-brand-red bg-brand-red/15 text-text-primary'
                          : 'border-border bg-bg-card text-text-secondary hover:border-brand-red/50'
                      }`}
                    >
                      <div className="relative h-14 w-full overflow-hidden rounded-md bg-black/40">
                        {thumbUrl && (
                          <img
                            src={thumbUrl}
                            alt={art.name}
                            loading="lazy"
                            className="h-full w-full object-contain"
                          />
                        )}
                        {selected && (
                          <span className="absolute right-1 top-1 grid size-4 place-items-center rounded-full bg-brand-red text-brand-contrast shadow">
                            <Check size={10} strokeWidth={3} aria-hidden="true" />
                          </span>
                        )}
                      </div>
                      <span className="w-full truncate text-[10px] font-semibold">{art.name}</span>
                    </button>
                  )
                })}
              </div>

              {artworks.length === 0 && (
                <p className="text-[11px] text-text-muted">
                  No artworks yet — upload an image below or click <strong>Create cover logo</strong>.
                </p>
              )}

              {uploadSlot}

              {/* Cover Artwork Zoom & Position Controls */}
              {coverArtworkId && (
                <div className="space-y-2.5 rounded-xl border border-border bg-bg-card p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-text-primary">Artwork Zoom & Position</span>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        className="btn-ghost-sm h-auto min-h-0 px-2 py-0.5 text-[10px]"
                        onClick={() => onChange?.({ cover_zoom: 0.7, cover_offset_x: 0, cover_offset_y: 0 })}
                      >
                        Zoom out (70%)
                      </button>
                      <button
                        type="button"
                        className="btn-ghost-sm h-auto min-h-0 px-2 py-0.5 text-[10px]"
                        onClick={() => onChange?.({ cover_zoom: 1, cover_offset_x: 0, cover_offset_y: 0 })}
                      >
                        <RotateCcw size={10} aria-hidden="true" /> Reset (100%)
                      </button>
                    </div>
                  </div>
                  <label className="block space-y-1 text-[11px] text-text-secondary">
                    <span className="flex justify-between">
                      <span>Zoom (zoom out &lt; 100% · zoom in &gt; 100%)</span>
                      <strong className="font-mono tabular-nums text-text-primary">{Math.round(coverZoom * 100)}%</strong>
                    </span>
                    <input
                      type="range"
                      aria-label="Cover artwork zoom"
                      min={25}
                      max={300}
                      step={5}
                      value={Math.round(coverZoom * 100)}
                      onChange={e => onChange?.({ cover_zoom: Number(e.target.value) / 100 })}
                      className="w-full accent-brand-red"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block space-y-1 text-[11px] text-text-secondary">
                      <span className="flex justify-between">
                        <span>Position X</span>
                        <strong className="font-mono tabular-nums text-text-primary">{Math.round(coverOffsetX)}%</strong>
                      </span>
                      <input
                        type="range"
                        aria-label="Cover artwork horizontal position"
                        min={-100}
                        max={100}
                        step={1}
                        value={Math.round(coverOffsetX)}
                        onChange={e => onChange?.({ cover_offset_x: Number(e.target.value) })}
                        className="w-full accent-brand-red"
                      />
                    </label>
                    <label className="block space-y-1 text-[11px] text-text-secondary">
                      <span className="flex justify-between">
                        <span>Position Y</span>
                        <strong className="font-mono tabular-nums text-text-primary">{Math.round(coverOffsetY)}%</strong>
                      </span>
                      <input
                        type="range"
                        aria-label="Cover artwork vertical position"
                        min={-100}
                        max={100}
                        step={1}
                        value={Math.round(coverOffsetY)}
                        onChange={e => onChange?.({ cover_offset_y: Number(e.target.value) })}
                        className="w-full accent-brand-red"
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}

          {studioTab === 'logo' && (
            <div className="space-y-3">
              <label className="relative block">
                <Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-text-muted" aria-hidden="true" />
                <input
                  type="text"
                  aria-label="Search official collection logos"
                  placeholder="Search Official Collections (e.g. Obsidian Flames, 151)…"
                  value={collectionQuery}
                  onChange={e => setCollectionQuery(e.target.value)}
                  className="input-sm w-full pl-8 text-xs"
                />
              </label>

              {/* Visual Collection Logo Grid */}
              <div
                className="grid max-h-48 grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3"
                role="listbox"
                aria-label="Official collection logos"
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={!coverLogoUrl}
                  onClick={() => handleSelectCollectionLogo(null)}
                  className={`flex flex-col items-center justify-center gap-1 rounded-xl border p-2 text-center transition-colors ${
                    !coverLogoUrl
                      ? 'border-brand-red bg-brand-red/15 text-text-primary'
                      : 'border-border bg-bg-card text-text-secondary hover:border-brand-red/50'
                  }`}
                >
                  <X size={16} className="text-text-muted" aria-hidden="true" />
                  <span className="text-[10px] font-semibold">No logo</span>
                </button>

                {filteredSets.map(setItem => {
                  const setLogo = resolveSetImageUrl(setItem, 'logo')
                  const selected = Boolean(coverLogoUrl) && (
                    String(coverLogoSetId) === String(setItem.id) || coverLogoUrl === setLogo
                  )
                  return (
                    <button
                      key={setItem.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      title={setItem.name}
                      onClick={() => handleSelectCollectionLogo(setItem)}
                      className={`relative flex flex-col items-center gap-1 rounded-xl border p-2 text-center transition-colors ${
                        selected
                          ? 'border-brand-red bg-brand-red/15 text-text-primary'
                          : 'border-border bg-bg-card text-text-secondary hover:border-brand-red/50'
                      }`}
                    >
                      <div className="flex h-10 w-full items-center justify-center">
                        <img
                          src={setLogo || '/pokeball.svg'}
                          alt={setItem.name}
                          loading="lazy"
                          className="max-h-10 max-w-full object-contain"
                        />
                      </div>
                      <span className="w-full truncate text-[10px] font-semibold">{setItem.name}</span>
                      {selected && (
                        <span className="absolute right-1 top-1 grid size-4 place-items-center rounded-full bg-brand-red text-brand-contrast shadow">
                          <Check size={10} strokeWidth={3} aria-hidden="true" />
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>

              {loadingSets && <p className="text-[11px] text-text-muted">Loading official collection logos…</p>}

              {/* Collection Logo Size, Position & Default Size */}
              {coverLogoUrl && (
                <div className="space-y-2.5 rounded-xl border border-border bg-bg-card p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-text-primary">Collection Logo Size & Position</span>
                    <div className="flex flex-wrap gap-1">
                      {[
                        { label: 'Top', y: -32 },
                        { label: 'Center', y: 0 },
                        { label: 'Bottom', y: 32 },
                      ].map(pos => (
                        <button
                          key={pos.label}
                          type="button"
                          className="btn-ghost-sm h-auto min-h-0 px-2 py-0.5 text-[10px]"
                          onClick={() => onChange?.({ cover_logo_x: 0, cover_logo_y: pos.y })}
                        >
                          {pos.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="block space-y-1 text-[11px] text-text-secondary">
                      <span className="flex justify-between">
                        <span>Logo width (% of binder cover)</span>
                        <strong className="font-mono tabular-nums text-text-primary">{Math.round(coverLogoSize)}%</strong>
                      </span>
                      <input
                        type="range"
                        aria-label="Collection logo size"
                        min={15}
                        max={100}
                        step={1}
                        value={Math.round(coverLogoSize)}
                        onChange={e => onChange?.({ cover_logo_size: Number(e.target.value) })}
                        className="w-full accent-brand-red"
                      />
                    </label>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="text-text-muted">
                        Saved default: <strong className="font-mono text-text-primary">{defaultLogoSize}%</strong> (applied to new binders)
                      </span>
                      <button
                        type="button"
                        className="btn-ghost-sm h-auto min-h-0 px-2 py-0.5 text-[11px] font-semibold text-brand-red"
                        onClick={() => {
                          const saved = saveDefaultCoverLogoSize(coverLogoSize)
                          setDefaultLogoSize(saved)
                          toast.success(`Default cover logo size set to ${saved}%`)
                        }}
                      >
                        Set as default size
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block space-y-1 text-[11px] text-text-secondary">
                      <span className="flex justify-between">
                        <span>Logo X</span>
                        <strong className="font-mono tabular-nums text-text-primary">{Math.round(coverLogoX)}%</strong>
                      </span>
                      <input
                        type="range"
                        aria-label="Collection logo horizontal position"
                        min={-45}
                        max={45}
                        step={1}
                        value={Math.round(coverLogoX)}
                        onChange={e => onChange?.({ cover_logo_x: Number(e.target.value) })}
                        className="w-full accent-brand-red"
                      />
                    </label>
                    <label className="block space-y-1 text-[11px] text-text-secondary">
                      <span className="flex justify-between">
                        <span>Logo Y</span>
                        <strong className="font-mono tabular-nums text-text-primary">{Math.round(coverLogoY)}%</strong>
                      </span>
                      <input
                        type="range"
                        aria-label="Collection logo vertical position"
                        min={-45}
                        max={45}
                        step={1}
                        value={Math.round(coverLogoY)}
                        onChange={e => onChange?.({ cover_logo_y: Number(e.target.value) })}
                        className="w-full accent-brand-red"
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}

          {(coverArtworkId || coverLogoUrl) && (
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
              <Checkbox
                checked={planner?.show_cover_title !== false}
                onChange={e => onChange?.({ show_cover_title: e.target.checked })}
              />
              <span>Show binder title & pocket count over cover</span>
            </label>
          )}
        </div>
      </div>

      {/* Collapsible Cover Painting PDF Export Panel */}
      {showExportPdf && pdfOpen && (
        <div className="space-y-3 rounded-xl border border-border bg-bg-card p-3.5" data-testid="binder-cover-pdf-panel">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-bold text-text-primary">Export Front Cover PDF (Painting / Tracing Reference)</h4>
              <p className="text-[11px] text-text-muted">
                Print at 100% scale to use as a full-color reference or exact 1:1 tracing guide before painting your binder.
              </p>
            </div>
            <span className="font-mono text-[11px] font-semibold text-text-secondary tabular-nums" data-testid="binder-cover-pdf-summary">
              {pdfPlan.pages.length} {pdfPaper.toUpperCase()} {pdfOrientationLabel} page{pdfPlan.pages.length === 1 ? '' : 's'}
              {pdfPlan.pages.length > 1 ? ` (${pdfPlan.cols}×${pdfPlan.rows} tiles)` : ''}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <span className="block text-[11px] font-semibold text-text-secondary">Painting template style</span>
              <div className="grid grid-cols-3 gap-1">
                {[
                  { id: 'color', label: 'Full Color' },
                  { id: 'light', label: 'Light Trace' },
                  { id: 'outline', label: 'Outline' },
                ].map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPdfPaintStyle(opt.id)}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                      pdfPaintStyle === opt.id
                        ? 'border-brand-red bg-brand-red text-brand-contrast'
                        : 'border-border bg-bg-elevated/40 text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <span className="block text-[11px] font-semibold text-text-secondary">Print scale</span>
              <div className="grid grid-cols-2 gap-1">
                {[
                  { id: 'actual', label: '1:1 Actual Size' },
                  { id: 'fit', label: 'Fit to 1 Page' },
                ].map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPdfScaleMode(opt.id)}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                      pdfScaleMode === opt.id
                        ? 'border-brand-red bg-brand-red text-brand-contrast'
                        : 'border-border bg-bg-elevated/40 text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <span className="block text-[11px] font-semibold text-text-secondary">Page orientation</span>
              <div className="grid grid-cols-3 gap-1">
                {[
                  { id: 'auto', label: 'Auto' },
                  { id: 'portrait', label: 'Portrait' },
                  { id: 'landscape', label: 'Landscape' },
                ].map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPdfOrientation(opt.id)}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                      pdfOrientation === opt.id
                        ? 'border-brand-red bg-brand-red text-brand-contrast'
                        : 'border-border bg-bg-elevated/40 text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <label className="text-[11px] text-text-secondary">
              Paper size
              <select className="select-sm mt-1 w-full text-xs" value={pdfPaper} onChange={e => setPdfPaper(e.target.value)}>
                <option value="a4">A4 (210 × 297 mm)</option>
                <option value="letter">US Letter (215.9 × 279.4 mm)</option>
              </select>
            </label>
            <label className="text-[11px] text-text-secondary">
              Binder cover width (mm)
              <input
                type="number"
                min={80}
                max={600}
                value={activeCoverWidthMm}
                onChange={e => setCustomWidthMm(Number(e.target.value) || defaultPhysical.widthMm)}
                className="input-sm mt-1 w-full text-xs tabular-nums"
              />
            </label>
            <label className="text-[11px] text-text-secondary">
              Binder cover height (mm)
              <input
                type="number"
                min={80}
                max={600}
                value={activeCoverHeightMm}
                onChange={e => setCustomHeightMm(Number(e.target.value) || defaultPhysical.heightMm)}
                className="input-sm mt-1 w-full text-xs tabular-nums"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                <Checkbox checked={pdfCutLines} onChange={e => setPdfCutLines(e.target.checked)} />
                <span>Dashed cut & alignment border</span>
              </label>
              <label className={`inline-flex items-center gap-2 text-xs ${pdfPlan.pages.length > 1 ? 'cursor-pointer text-text-secondary' : 'cursor-not-allowed text-text-muted/70'}`}>
                <Checkbox checked={pdfOverlap} disabled={pdfPlan.pages.length <= 1} onChange={e => setPdfOverlap(e.target.checked)} />
                <span>5 mm tape overlap & alignment marks</span>
              </label>
            </div>
            <button
              type="button"
              className="btn-primary-sm text-xs"
              disabled={pdfBusy}
              onClick={handleExportCoverPdf}
            >
              <Download size={13} aria-hidden="true" />
              {pdfBusy ? 'Building PDF…' : 'Download Cover PDF'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

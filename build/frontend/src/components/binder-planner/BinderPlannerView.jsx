import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  Image as ImageIcon,
  Layers,
  Link2,
  Lock,
  Maximize2,
  Minimize2,
  Settings2,
  Trash2,
  Unlock,
  X,
} from 'lucide-react'
import toast from 'react-hot-toast'
import {
  createBinderPlanner,
  deleteBinderPlanner,
  getApiErrorMessage,
  getBinderPlannerBySource,
  getBinderPlannerResizePreview,
  getBinderPlannerSources,
  updateBinderPlanner,
} from '../../api/client'
import {
  placeOrSwapPlacement,
  spreadForPage,
  spreadPages,
  totalSpreads,
} from '../../utils/binderPlannerGrid'
import { downloadBinderArtworkPdf } from '../../utils/binderArtworkPdf'
import LoadingIndicator from '../ui/LoadingIndicator'
import Modal from '../ui/Modal'
import BinderFlipBook from './BinderFlipBook'
import ArtworkToolModal from './ArtworkToolModal'

const COLOR_SWATCHES = ['#1e293b', '#0f172a', '#7f1d1d', '#14532d', '#1e3a8a', '#4c1d95', '#78350f', '#18181b', '#f8fafc']

export default function BinderPlannerView({ sourceKind, sourceId, defaultTitle = 'Binder Planner' }) {
  const queryClient = useQueryClient()
  const [spreadIndex, setSpreadIndex] = useState(1) // Opens with Page 1 on the right by default
  const [fullscreen, setFullscreen] = useState(false)
  const [showOwnership, setShowOwnership] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [cardSearch, setCardSearch] = useState('')
  const [sourceFilter, setSourceFilter] = useState('all')
  const [includePlaceholders, setIncludePlaceholders] = useState(false)
  const [pendingPlacement, setPendingPlacement] = useState(null)

  // Modals
  const [artworkModalOpen, setArtworkModalOpen] = useState(false)
  const [editingArtwork, setEditingArtwork] = useState(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportPaper, setExportPaper] = useState('a4')
  const [exportCutLines, setExportCutLines] = useState(true)
  const [exportLabels, setExportLabels] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(null)
  const exportAbortRef = useRef(null)

  // Creation state (when no planner exists yet for this source)
  const [newName, setNewName] = useState(defaultTitle)
  const [newSizeId, setNewSizeId] = useState('3x3')
  const [newOuterColor, setNewOuterColor] = useState('#1e293b')
  const [newInsideColor, setNewInsideColor] = useState('#0f172a')

  // Settings form state
  const [editName, setEditName] = useState('')
  const [editOuterColor, setEditOuterColor] = useState('#1e293b')
  const [editInsideColor, setEditInsideColor] = useState('#0f172a')
  const [resizeWarning, setResizeWarning] = useState(null)

  useEffect(() => {
    setNewName(defaultTitle)
  }, [defaultTitle])

  const queryKey = ['binder-planner', sourceKind, String(sourceId)]
  const { data, isLoading, isError } = useQuery({
    queryKey,
    queryFn: () => getBinderPlannerBySource(sourceKind, sourceId),
    enabled: Boolean(sourceKind && sourceId),
  })

  const planner = data?.planner || null
  const cards = data?.cards || []
  const sizes = data?.sizes || []
  const readOnly = Boolean(data?.read_only)

  const { data: linkableSources } = useQuery({
    queryKey: ['binder-planner-sources', planner?.id || 'none'],
    queryFn: () => getBinderPlannerSources(planner?.id || null),
    enabled: settingsOpen && !readOnly && Boolean(planner),
  })

  useEffect(() => {
    if (!planner) return
    setEditName(planner.name || defaultTitle)
    setEditOuterColor(planner.outer_color || '#1e293b')
    setEditInsideColor(planner.inside_color || '#0f172a')
    const maxSpread = totalSpreads(planner.pages) - 1
    setSpreadIndex(prev => Math.min(prev, maxSpread))
  }, [planner?.id, planner?.pages, planner?.name, planner?.outer_color, planner?.inside_color, defaultTitle])

  // Keyboard navigation (Left/Right arrows, Escape to exit fullscreen)
  useEffect(() => {
    if (!planner) return undefined
    const onKeyDown = event => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName)) return
      if (event.key === 'Escape' && fullscreen) {
        setFullscreen(false)
        return
      }
      if (artworkModalOpen || settingsOpen || exportOpen) return
      const maxSpread = totalSpreads(planner.pages) - 1
      if (event.key === 'ArrowRight') setSpreadIndex(prev => Math.min(maxSpread, prev + 1))
      else if (event.key === 'ArrowLeft') setSpreadIndex(prev => Math.max(0, prev - 1))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [planner, fullscreen, artworkModalOpen, settingsOpen, exportOpen])

  const createMutation = useMutation({
    mutationFn: () => createBinderPlanner({
      name: newName.trim() || defaultTitle,
      size_id: newSizeId,
      outer_color: newOuterColor,
      inside_color: newInsideColor,
      linked_sources: [{ kind: sourceKind, id: String(sourceId) }],
    }),
    onSuccess: created => {
      queryClient.setQueryData(queryKey, created)
      setSpreadIndex(1)
      toast.success('Binder planner created')
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  const updateMutation = useMutation({
    mutationFn: body => updateBinderPlanner(planner.id, body),
    onSuccess: updated => {
      queryClient.setQueryData(queryKey, updated)
      queryClient.invalidateQueries({ queryKey: ['binder-planner'] })
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteBinderPlanner(planner.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['binder-planner'] })
      setSettingsOpen(false)
      setFullscreen(false)
      toast.success('Binder planner deleted')
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  const ownershipByKey = useMemo(() => {
    const map = new Map()
    for (const card of cards) map.set(card.item_key, card)
    return map
  }, [cards])

  const placedCardKeys = useMemo(() => {
    const set = new Set()
    for (const item of planner?.placements || []) {
      if (item.type === 'card' && item.card_ref?.item_key) set.add(item.card_ref.item_key)
    }
    return set
  }, [planner?.placements])

  const hasPokedexSource = useMemo(
    () => (planner?.linked_sources || []).some(src => src.kind === 'pokedex'),
    [planner?.linked_sources],
  )

  const distinctSourceLabels = useMemo(() => {
    const map = new Map()
    for (const card of cards) {
      const key = `${card.source_kind}:${card.source_id}`
      if (!map.has(key)) map.set(key, card.source_label || key)
    }
    return Array.from(map.entries())
  }, [cards])

  const unplacedCards = useMemo(() => {
    const needle = cardSearch.trim().toLowerCase()
    return cards.filter(card => {
      if (placedCardKeys.has(card.item_key)) return false
      if (card.is_placeholder && !includePlaceholders) return false
      if (sourceFilter !== 'all' && `${card.source_kind}:${card.source_id}` !== sourceFilter) return false
      if (!needle) return true
      return (
        String(card.name || '').toLowerCase().includes(needle) ||
        String(card.number || '').toLowerCase().includes(needle) ||
        String(card.source_label || '').toLowerCase().includes(needle)
      )
    })
  }, [cards, placedCardKeys, includePlaceholders, sourceFilter, cardSearch])

  const artworkCount = useMemo(
    () => (planner?.placements || []).filter(item => item.type === 'artwork').length,
    [planner?.placements],
  )

  const commitPlacements = nextPlacements => {
    updateMutation.mutate({ placements: nextPlacements })
  }

  const handlePlaceItem = (incoming, target) => {
    if (!planner || readOnly) return
    const result = placeOrSwapPlacement(planner.placements, incoming, target, {
      cols: planner.cols,
      rows: planner.rows,
      pages: planner.pages,
    })
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    setPendingPlacement(null)
    commitPlacements(result.placements)
  }

  const handleDropAt = (event, target) => {
    if (readOnly) return
    const raw = event.dataTransfer.getData('application/x-pokevault-binder')
    if (!raw) return
    try {
      const payload = JSON.parse(raw)
      if (payload.kind === 'placement') {
        handlePlaceItem(payload.placement, target)
      } else if (payload.kind === 'card') {
        const card = payload.card
        handlePlaceItem(
          {
            type: 'card',
            span_cols: 1,
            span_rows: 1,
            span_spread: false,
            card_ref: {
              source_kind: card.source_kind,
              source_id: card.source_id,
              item_key: card.item_key,
              card_id: card.card_id,
              variant_key: card.variant_key,
              variant_name: card.variant_name,
              pokedex_entry_id: card.pokedex_entry_id,
              is_placeholder: Boolean(card.is_placeholder),
              name: card.name,
              number: card.number,
              image: card.image,
            },
          },
          target,
        )
      }
    } catch {
      /* ignore non-binder drag payloads */
    }
  }

  const handleSlotClick = (target, existingPlacement) => {
    if (readOnly) return
    if (pendingPlacement) {
      handlePlaceItem(pendingPlacement, target)
      return
    }
    if (existingPlacement) {
      // Allow tap-to-swap on mobile/touch by selecting an already-placed item.
      setPendingPlacement(existingPlacement)
      toast('Tap another pocket to move or swap', { duration: 2000 })
    }
  }

  const handleRemovePlacement = placementId => {
    if (!planner || readOnly) return
    commitPlacements((planner.placements || []).filter(item => item.id !== placementId))
  }

  const handleConfirmArtwork = artConfig => {
    if (!planner) return
    if (artConfig.id) {
      // Editing an existing placed artwork in place.
      const rest = (planner.placements || []).filter(item => item.id !== artConfig.id)
      const result = placeOrSwapPlacement(rest, artConfig, { page: artConfig.page, row: artConfig.row, col: artConfig.col }, {
        cols: planner.cols,
        rows: planner.rows,
        pages: planner.pages,
      })
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      commitPlacements(result.placements)
      toast.success('Artwork framing updated')
    } else {
      setPendingPlacement(artConfig)
      toast('Click any pocket in the binder to place this artwork', { duration: 3000 })
    }
  }

  const handleRequestSizeChange = async nextSizeId => {
    if (!planner || nextSizeId === planner.size_id) return
    if (planner.size_locked) {
      toast.error('Unlock binder size first before changing dimensions.')
      return
    }
    try {
      const preview = await getBinderPlannerResizePreview(planner.id, nextSizeId)
      if (preview.overflow_count > 0) {
        setResizeWarning({ sizeId: nextSizeId, ...preview })
        return
      }
      updateMutation.mutate({ size_id: nextSizeId, confirm_overflow: false }, {
        onSuccess: () => toast.success('Binder size updated'),
      })
    } catch (error) {
      toast.error(getApiErrorMessage(error))
    }
  }

  const handleToggleLinkedSource = (kind, id) => {
    if (!planner) return
    const current = planner.linked_sources || []
    const exists = current.some(src => src.kind === kind && String(src.id) === String(id))
    let next
    if (exists) {
      if (current.length <= 1) {
        toast.error('A binder planner must keep at least one linked source.')
        return
      }
      next = current.filter(src => !(src.kind === kind && String(src.id) === String(id)))
    } else {
      next = [...current, { kind, id: String(id) }]
    }
    updateMutation.mutate({ linked_sources: next }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['binder-planner-sources'] })
        toast.success(exists ? 'Source unlinked' : 'Source merged into binder')
      },
    })
  }

  const handleExportPdf = async () => {
    if (!planner) return
    const controller = new AbortController()
    exportAbortRef.current = controller
    setExporting(true)
    setExportProgress({ completed: 0, total: 1 })
    try {
      const res = await downloadBinderArtworkPdf({
        planner,
        paper: exportPaper,
        cutLines: exportCutLines,
        slotLabels: exportLabels,
        signal: controller.signal,
        onProgress: setExportProgress,
      })
      toast.success(`Exported ${res.count} artwork card tile${res.count === 1 ? '' : 's'} to PDF`)
      setExportOpen(false)
    } catch (error) {
      if (error?.name !== 'AbortError') toast.error(error?.message || 'Could not export artwork PDF')
    } finally {
      setExporting(false)
      setExportProgress(null)
      exportAbortRef.current = null
    }
  }

  if (isLoading) return <LoadingIndicator label="Loading binder planner" />
  if (isError) return <p role="alert" className="text-sm text-brand-red">Could not load the binder planner.</p>

  // No planner created yet for this source.
  if (!planner) {
    if (readOnly) {
      return (
        <div className="rounded-2xl border border-border bg-bg-card p-8 text-center">
          <BookOpen size={28} className="mx-auto text-text-muted" aria-hidden="true" />
          <p className="mt-3 text-sm font-semibold text-text-primary">No Binder Planner yet</p>
          <p className="mt-1 text-xs text-text-muted">The owner has not set up a binder layout for this view yet.</p>
        </div>
      )
    }
    return (
      <section className="mx-auto max-w-xl space-y-4 rounded-2xl border border-border bg-bg-card p-5" aria-label="Create binder planner">
        <div className="flex items-start gap-3">
          <span className="rounded-xl border border-border bg-bg-elevated p-2.5 text-brand-red">
            <BookOpen size={22} aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-base font-bold text-text-primary">Create Binder Planner</h2>
            <p className="mt-0.5 text-xs text-text-secondary">
              Starts empty so you can arrange cards, merge other collections or binders, and add custom multi-pocket artwork.
            </p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-text-muted sm:col-span-2">
            Binder title
            <input className="input mt-1 w-full" value={newName} onChange={event => setNewName(event.target.value)} />
          </label>
          <label className="text-xs text-text-muted sm:col-span-2">
            Binder size
            <select className="select mt-1 w-full" value={newSizeId} onChange={event => setNewSizeId(event.target.value)}>
              {sizes.map(size => (
                <option key={size.id} value={size.id}>
                  {size.name} · {size.cols}×{size.rows} · {size.pages} pages
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-text-muted">
            Outer cover color
            <div className="mt-1 flex items-center gap-2">
              <input type="color" value={newOuterColor} onChange={event => setNewOuterColor(event.target.value)} className="h-9 w-12 cursor-pointer rounded border border-border bg-transparent" />
              <input className="input flex-1 font-mono text-xs" value={newOuterColor} onChange={event => setNewOuterColor(event.target.value)} />
            </div>
          </label>
          <label className="text-xs text-text-muted">
            Inside page color
            <div className="mt-1 flex items-center gap-2">
              <input type="color" value={newInsideColor} onChange={event => setNewInsideColor(event.target.value)} className="h-9 w-12 cursor-pointer rounded border border-border bg-transparent" />
              <input className="input flex-1 font-mono text-xs" value={newInsideColor} onChange={event => setNewInsideColor(event.target.value)} />
            </div>
          </label>
        </div>
        <button type="button" className="btn-primary w-full" disabled={createMutation.isPending} onClick={() => createMutation.mutate()}>
          {createMutation.isPending ? 'Creating…' : 'Create empty binder planner'}
        </button>
      </section>
    )
  }

  const maxSpread = totalSpreads(planner.pages) - 1
  const spreadInfo = spreadPages(spreadIndex, planner.pages)
  const spreadLabel =
    spreadInfo.kind === 'front-cover'
      ? 'Front Cover'
      : spreadInfo.kind === 'back-cover'
        ? 'Back Cover'
        : spreadInfo.kind === 'first-page'
          ? `Inside Cover | Page 1 of ${planner.pages}`
          : spreadInfo.kind === 'last-page'
            ? `Page ${planner.pages} | Inside Back Cover`
            : `Pages ${spreadInfo.left} – ${spreadInfo.right} of ${planner.pages}`

  const containerClass = fullscreen
    ? 'fixed inset-0 z-50 flex flex-col bg-bg p-3 sm:p-4'
    : 'flex flex-col space-y-3 rounded-2xl border border-border bg-bg-card/40 p-3 sm:p-4'

  return (
    <section className={containerClass} aria-label="Binder Planner workspace">
      {/* Compact Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-bg-card px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-ghost px-2 py-1.5"
            aria-label="Previous spread"
            disabled={spreadIndex <= 0}
            onClick={() => setSpreadIndex(prev => Math.max(0, prev - 1))}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          <span className="min-w-36 text-center text-xs font-bold text-text-primary">{spreadLabel}</span>
          <button
            type="button"
            className="btn-ghost px-2 py-1.5"
            aria-label="Next spread"
            disabled={spreadIndex >= maxSpread}
            onClick={() => setSpreadIndex(prev => Math.min(maxSpread, prev + 1))}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
          <label className="hidden items-center gap-1.5 text-xs text-text-muted sm:flex">
            <span>Go to page</span>
            <input
              type="number"
              min="1"
              max={planner.pages}
              className="input w-16 py-1 text-xs"
              placeholder="1"
              onChange={event => {
                const value = Number(event.target.value)
                if (value >= 1 && value <= planner.pages) setSpreadIndex(spreadForPage(value, planner.pages))
              }}
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-bg-elevated px-2.5 py-1.5 text-xs font-medium text-text-secondary">
            <input
              type="checkbox"
              checked={showOwnership}
              onChange={event => setShowOwnership(event.target.checked)}
            />
            Show owned / missing
          </label>

          {!readOnly && (
            <>
              <button
                type="button"
                className={drawerOpen ? 'btn-primary py-1.5 text-xs' : 'btn-secondary py-1.5 text-xs'}
                onClick={() => setDrawerOpen(prev => !prev)}
              >
                <Layers size={14} aria-hidden="true" /> Cards ({unplacedCards.length})
              </button>
              <button
                type="button"
                className="btn-secondary py-1.5 text-xs"
                onClick={() => { setEditingArtwork(null); setArtworkModalOpen(true) }}
              >
                <ImageIcon size={14} aria-hidden="true" /> Artwork
              </button>
              <button
                type="button"
                className="btn-secondary py-1.5 text-xs"
                disabled={!artworkCount}
                onClick={() => setExportOpen(true)}
                title={artworkCount ? 'Export placed artworks as 63×88mm PDF cards' : 'Add an artwork to export'}
              >
                <Download size={14} aria-hidden="true" /> Export Art PDF
              </button>
              <button
                type="button"
                className="btn-ghost py-1.5 text-xs"
                aria-label="Binder settings"
                onClick={() => setSettingsOpen(true)}
              >
                <Settings2 size={15} aria-hidden="true" /> Settings
              </button>
            </>
          )}

          <button
            type="button"
            className="btn-ghost py-1.5 text-xs"
            aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
            onClick={() => setFullscreen(prev => !prev)}
          >
            {fullscreen ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
            <span className="hidden sm:inline">{fullscreen ? 'Exit full screen' : 'Full screen'}</span>
          </button>
        </div>
      </div>

      {pendingPlacement && !readOnly && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand-red/40 bg-brand-red/10 px-3 py-2 text-xs text-text-primary">
          <span>
            {pendingPlacement.type === 'artwork'
              ? `Ready to place ${pendingPlacement.span_cols}×${pendingPlacement.span_rows}${pendingPlacement.span_spread ? ' (2-page spread)' : ''} artwork — click a target pocket.`
              : `Selected "${pendingPlacement.card_ref?.name || 'card'}" — click a pocket to place or swap.`}
          </span>
          <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setPendingPlacement(null)}>
            <X size={13} aria-hidden="true" /> Cancel
          </button>
        </div>
      )}

      {/* Main stage: Flipbook + optional collapsible Card Tray */}
      <div className={`relative flex min-h-0 flex-1 flex-col gap-3 lg:flex-row ${fullscreen ? 'overflow-hidden' : 'min-h-[520px]'}`}>
        <div className="flex min-w-0 flex-1 items-center justify-center overflow-hidden rounded-xl border border-border/60 bg-black/25 p-2">
          <BinderFlipBook
            planner={planner}
            spreadIndex={spreadIndex}
            onChangeSpread={setSpreadIndex}
            ownershipByKey={ownershipByKey}
            showOwnership={showOwnership}
            readOnly={readOnly}
            fullscreen={fullscreen}
            pendingPlacement={pendingPlacement}
            onDropAt={handleDropAt}
            onSlotClick={handleSlotClick}
            onRemovePlacement={handleRemovePlacement}
            onEditArtwork={placement => { setEditingArtwork(placement); setArtworkModalOpen(true) }}
          />
        </div>

        {!readOnly && drawerOpen && (
          <aside
            aria-label="Unplaced cards tray"
            className="flex max-h-64 w-full shrink-0 flex-col gap-2.5 overflow-hidden rounded-xl border border-border bg-bg-card p-3 lg:max-h-none lg:w-80"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-secondary">
                Unplaced Cards ({unplacedCards.length})
              </h3>
              <button type="button" aria-label="Close card tray" className="btn-ghost p-1" onClick={() => setDrawerOpen(false)}>
                <X size={14} aria-hidden="true" />
              </button>
            </div>
            <input
              className="input w-full py-1.5 text-xs"
              placeholder="Filter cards by name or #"
              value={cardSearch}
              onChange={event => setCardSearch(event.target.value)}
            />
            {distinctSourceLabels.length > 1 && (
              <select className="select w-full py-1.5 text-xs" value={sourceFilter} onChange={event => setSourceFilter(event.target.value)}>
                <option value="all">All linked sources ({distinctSourceLabels.length})</option>
                {distinctSourceLabels.map(([key, label]) => (
                  <option key={key} value={key}>{label}</option>
                ))}
              </select>
            )}
            {hasPokedexSource && (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                <input
                  type="checkbox"
                  checked={includePlaceholders}
                  onChange={event => setIncludePlaceholders(event.target.checked)}
                />
                Show Pokédex placeholders (no preferred card)
              </label>
            )}
            <p className="text-[11px] text-text-muted">Drag a card onto a pocket, or click a card then click a pocket.</p>
            <div className="grid flex-1 grid-cols-2 gap-2 overflow-y-auto pr-1 content-start">
              {unplacedCards.slice(0, 120).map(card => (
                <div
                  key={card.item_key}
                  draggable
                  onDragStart={event => {
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('application/x-pokevault-binder', JSON.stringify({ kind: 'card', card }))
                  }}
                  onClick={() => setPendingPlacement({
                    type: 'card',
                    span_cols: 1,
                    span_rows: 1,
                    span_spread: false,
                    card_ref: {
                      source_kind: card.source_kind,
                      source_id: card.source_id,
                      item_key: card.item_key,
                      card_id: card.card_id,
                      variant_key: card.variant_key,
                      variant_name: card.variant_name,
                      pokedex_entry_id: card.pokedex_entry_id,
                      is_placeholder: Boolean(card.is_placeholder),
                      name: card.name,
                      number: card.number,
                      image: card.image,
                    },
                  })}
                  className="cursor-grab rounded-lg border border-border bg-bg-elevated p-1.5 text-left transition-colors hover:border-brand-red active:cursor-grabbing"
                >
                  <div className="relative aspect-[63/88] w-full overflow-hidden rounded bg-black/30">
                    <img
                      src={card.image || '/pokeball.svg'}
                      alt={card.name}
                      loading="lazy"
                      className={`h-full w-full ${card.is_placeholder ? 'object-contain p-2' : 'object-cover'}`}
                    />
                    {showOwnership && (
                      <span className={`absolute right-1 top-1 rounded-full px-1 py-0.5 text-[8px] font-black text-black ${card.owned ? 'bg-green' : 'bg-yellow'}`}>
                        {card.owned ? 'In' : 'Missing'}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 truncate text-[10px] font-semibold text-text-primary" title={card.name}>{card.name}</p>
                  <p className="truncate text-[9px] text-text-muted">
                    {card.number ? `#${card.number}` : ''}{card.is_placeholder ? ' · Placeholder' : ''}
                  </p>
                </div>
              ))}
              {!unplacedCards.length && (
                <p className="col-span-2 py-8 text-center text-xs text-text-muted">No matching unplaced cards.</p>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Artwork Tool Modal */}
      {!readOnly && (
        <ArtworkToolModal
          isOpen={artworkModalOpen}
          onClose={() => { setArtworkModalOpen(false); setEditingArtwork(null) }}
          planner={planner}
          editingPlacement={editingArtwork}
          onConfirmArtwork={handleConfirmArtwork}
        />
      )}

      {/* Binder Settings & Linked Sources Modal */}
      {!readOnly && (
        <Modal isOpen={settingsOpen} onClose={() => { setSettingsOpen(false); setResizeWarning(null) }} title="Binder Planner Settings" size="lg">
          <div className="space-y-5 p-4 sm:p-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs text-text-muted sm:col-span-2">
                Binder title
                <input className="input mt-1 w-full" value={editName} onChange={event => setEditName(event.target.value)} />
              </label>

              <div className="space-y-1.5">
                <span className="text-xs text-text-muted">Outer cover color</span>
                <div className="flex items-center gap-2">
                  <input type="color" value={editOuterColor} onChange={event => setEditOuterColor(event.target.value)} className="h-9 w-12 cursor-pointer rounded border border-border bg-transparent" />
                  <input className="input flex-1 font-mono text-xs" value={editOuterColor} onChange={event => setEditOuterColor(event.target.value)} />
                </div>
                <div className="flex flex-wrap gap-1">
                  {COLOR_SWATCHES.map(hex => (
                    <button key={`out-${hex}`} type="button" aria-label={`Outer color ${hex}`} onClick={() => setEditOuterColor(hex)} className="size-5 rounded-full border border-white/25" style={{ backgroundColor: hex }} />
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-xs text-text-muted">Inside page color</span>
                <div className="flex items-center gap-2">
                  <input type="color" value={editInsideColor} onChange={event => setEditInsideColor(event.target.value)} className="h-9 w-12 cursor-pointer rounded border border-border bg-transparent" />
                  <input className="input flex-1 font-mono text-xs" value={editInsideColor} onChange={event => setEditInsideColor(event.target.value)} />
                </div>
                <div className="flex flex-wrap gap-1">
                  {COLOR_SWATCHES.map(hex => (
                    <button key={`in-${hex}`} type="button" aria-label={`Inside color ${hex}`} onClick={() => setEditInsideColor(hex)} className="size-5 rounded-full border border-white/25" style={{ backgroundColor: hex }} />
                  ))}
                </div>
              </div>

              <div className="sm:col-span-2">
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  onClick={() => updateMutation.mutate({ name: editName, outer_color: editOuterColor, inside_color: editInsideColor }, { onSuccess: () => toast.success('Binder appearance saved') })}
                >
                  Save title & colors
                </button>
              </div>
            </div>

            {/* Locked Binder Size Section */}
            <div className="space-y-2.5 rounded-xl border border-border bg-bg-elevated/60 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-text-primary">Binder Size</h3>
                  <p className="text-[11px] text-text-muted">
                    Size is locked to protect placed cards. Unlock before changing dimensions.
                  </p>
                </div>
                <button
                  type="button"
                  className={planner.size_locked ? 'btn-secondary py-1 text-xs' : 'btn-ghost py-1 text-xs text-yellow'}
                  onClick={() => updateMutation.mutate({ size_locked: !planner.size_locked })}
                >
                  {planner.size_locked ? <><Lock size={13} aria-hidden="true" /> Unlock size</> : <><Unlock size={13} aria-hidden="true" /> Lock size</>}
                </button>
              </div>

              <select
                className="select w-full"
                disabled={Boolean(planner.size_locked)}
                value={planner.size_id}
                onChange={event => handleRequestSizeChange(event.target.value)}
                aria-label="Binder size"
              >
                {sizes.map(size => (
                  <option key={size.id} value={size.id}>
                    {size.name} · {size.cols}×{size.rows} · {size.pages} pages
                  </option>
                ))}
              </select>

              {resizeWarning && (
                <div role="alert" className="space-y-2 rounded-xl border border-yellow/40 bg-yellow/10 p-3 text-xs">
                  <p className="font-bold text-yellow">Resize warning</p>
                  <p className="text-text-secondary">
                    Changing to <strong>{resizeWarning.size.name}</strong> will move{' '}
                    <strong>{resizeWarning.overflow_count}</strong> placed item(s) ({resizeWarning.overflow_cards} card(s), {resizeWarning.overflow_artworks} artwork(s)) that no longer fit back to the unplaced tray. Your collections and saved artwork library are not deleted.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn-primary py-1 text-xs"
                      onClick={() => {
                        updateMutation.mutate(
                          { size_id: resizeWarning.sizeId, confirm_overflow: true },
                          {
                            onSuccess: () => {
                              setResizeWarning(null)
                              toast.success('Binder resized; overflowing items moved to tray')
                            },
                          },
                        )
                      }}
                    >
                      Confirm resize & move to tray
                    </button>
                    <button type="button" className="btn-ghost py-1 text-xs" onClick={() => setResizeWarning(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Linked / Merged Sources */}
            <div className="space-y-2.5 rounded-xl border border-border bg-bg-elevated/60 p-3.5">
              <div className="flex items-center gap-1.5">
                <Link2 size={14} className="text-brand-red" aria-hidden="true" />
                <h3 className="text-xs font-bold text-text-primary">Linked & Merged Sources</h3>
              </div>
              <p className="text-[11px] text-text-muted">
                Merge multiple Collections, Binders, or Pokédex generations into this single binder book. It will appear in every linked view.
              </p>

              {linkableSources && (
                <div className="grid max-h-56 gap-3 overflow-y-auto pr-1 sm:grid-cols-3">
                  {[
                    ['Collections', linkableSources.collections || []],
                    ['Binders', linkableSources.binders || []],
                    ['Pokédex', linkableSources.pokedex || []],
                  ].map(([groupTitle, list]) => (
                    <div key={groupTitle} className="space-y-1">
                      <p className="text-[10px] font-black uppercase tracking-wider text-text-muted">{groupTitle}</p>
                      {list.map(item => {
                        const checked = (planner.linked_sources || []).some(
                          src => src.kind === item.kind && String(src.id) === String(item.id),
                        )
                        const claimed = Boolean(item.claimed_by) && !checked
                        return (
                          <label
                            key={`${item.kind}:${item.id}`}
                            className={`flex items-start gap-1.5 rounded-lg p-1 text-xs ${claimed ? 'opacity-50' : 'cursor-pointer hover:bg-bg-card'}`}
                            title={claimed ? `Already linked to ${item.claimed_by.name}` : item.name}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={claimed || updateMutation.isPending}
                              onChange={() => handleToggleLinkedSource(item.kind, item.id)}
                              className="mt-0.5"
                            />
                            <span className="min-w-0 truncate text-text-secondary">
                              {item.name}
                              {claimed && <span className="block text-[10px] text-text-muted">In: {item.claimed_by.name}</span>}
                            </span>
                          </label>
                        )
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <button
                type="button"
                className="btn-ghost text-xs text-brand-red hover:bg-brand-red/10"
                disabled={deleteMutation.isPending}
                onClick={() => {
                  if (window.confirm(`Delete binder planner "${planner.name}"? Your collections, cards and uploaded artworks remain intact.`)) {
                    deleteMutation.mutate()
                  }
                }}
              >
                <Trash2 size={14} aria-hidden="true" /> Delete binder planner
              </button>
              <button type="button" className="btn-primary text-xs" onClick={() => setSettingsOpen(false)}>Done</button>
            </div>
          </div>
        </Modal>
      )}

      {/* Artwork PDF Exporter Modal */}
      {!readOnly && (
        <Modal isOpen={exportOpen} onClose={() => { if (!exporting) setExportOpen(false) }} title="Export Artwork Cards PDF" size="md">
          <div className="space-y-4 p-4 sm:p-5">
            <p className="text-xs text-text-secondary">
              Exports all placed artworks ({artworkCount}) sliced into actual-size <strong>63×88 mm</strong> Pokémon card tiles ready to print at 100% scale and sleeve into your binder.
            </p>
            <label className="block text-xs text-text-muted">
              Paper size
              <select className="select mt-1 w-full" value={exportPaper} onChange={event => setExportPaper(event.target.value)} disabled={exporting}>
                <option value="a4">A4 (3×3 cards per page)</option>
                <option value="letter">US Letter (3×3 cards per page)</option>
              </select>
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
              <input type="checkbox" checked={exportCutLines} onChange={event => setExportCutLines(event.target.checked)} disabled={exporting} />
              Draw cut guide borders
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
              <input type="checkbox" checked={exportLabels} onChange={event => setExportLabels(event.target.checked)} disabled={exporting} />
              Print page & slot labels (e.g. P2 · R1C1)
            </label>
            {exportProgress && (
              <p className="text-xs font-semibold text-text-primary">
                Rendering tile {exportProgress.completed} / {exportProgress.total}…
              </p>
            )}
            <div className="flex justify-end gap-2">
              {exporting ? (
                <button type="button" className="btn-ghost text-brand-red" onClick={() => exportAbortRef.current?.abort()}>
                  Cancel export
                </button>
              ) : (
                <>
                  <button type="button" className="btn-ghost" onClick={() => setExportOpen(false)}>Cancel</button>
                  <button type="button" className="btn-primary" onClick={handleExportPdf}>
                    <Download size={14} aria-hidden="true" /> Download PDF
                  </button>
                </>
              )}
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}

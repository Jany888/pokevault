import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Link2,
  Lock,
  Maximize2,
  Minimize2,
  Pencil,
  Settings2,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react'
import toast from 'react-hot-toast'
import {
  createBinderPlanner,
  deleteBinderPlanner,
  getApiErrorMessage,
  getBinderArtworks,
  getBinderPlannerBySource,
  getBinderPlannerResizePreview,
  getBinderPlannerSources,
  updateBinderPlanner,
  uploadBinderArtwork,
} from '../../api/client'
import {
  autoAddCardsInOrder,
  placeOrSwapPlacement,
  shiftCardsFromPlacement,
  spreadForPage,
  spreadPages,
  totalSpreads,
} from '../../utils/binderPlannerGrid'
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext'
import { downloadBinderArtworkPdf } from '../../utils/binderArtworkPdf'
import { extractArtworkGroups } from '../../utils/binderArtworkGroups'
import Checkbox from '../ui/Checkbox'
import LoadingIndicator from '../ui/LoadingIndicator'
import Modal from '../ui/Modal'
import SearchableCheckboxList from '../ui/SearchableCheckboxList'
import SegmentedControl from '../ui/SegmentedControl'
import BinderFlipBook from './BinderFlipBook'
import BinderFlatSpread from './BinderFlatSpread'
import BinderCoverStudio from './BinderCoverStudio'
import ArtworkToolModal from './ArtworkToolModal'
import ArtworkManagerModal from './ArtworkManagerModal'
import {
  downloadBinderSpreadPng,
  loadDefaultCoverLogoSize,
  parseBinderPlanFile,
  serializeBinderPlanFile,
  triggerFileDownload,
} from '../../utils/binderLocalStore'

const COLOR_SWATCHES = ['#1e293b', '#0f172a', '#7f1d1d', '#14532d', '#1e3a8a', '#4c1d95', '#78350f', '#18181b', '#f8fafc']

function defaultCoverFields() {
  return {
    cover_artwork_id: null,
    cover_zoom: 1,
    cover_offset_x: 0,
    cover_offset_y: 0,
    cover_logo_set_id: null,
    cover_logo_url: null,
    cover_logo_size: loadDefaultCoverLogoSize(),
    cover_logo_x: 0,
    cover_logo_y: 0,
    show_cover_title: true,
  }
}

export default function BinderPlannerView({ sourceKind, sourceId, defaultTitle = 'Binder Planner' }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const confirmDialog = useConfirmDialog()
  const [spreadIndex, setSpreadIndex] = useState(0) // Starts closed on front cover; auto-opens after 2s
  const autoOpenHandledRef = useRef(null)
  const autoOpenTimerRef = useRef(null)
  const [fullscreen, setFullscreen] = useState(false)
  const [viewMode, setViewMode] = useState(() => {
    try {
      const saved = localStorage.getItem('pokevault-binder-view-mode')
      if (saved === '2d' || saved === '3d') return saved
    } catch {
      // ignore storage errors
    }
    return typeof window !== 'undefined' && window.innerWidth < 768 ? '2d' : '3d'
  })
  const [jsonBusy, setJsonBusy] = useState(false)
  const importPlanInputRef = useRef(null)
  const handleChangeViewMode = nextMode => {
    setViewMode(nextMode)
    try { localStorage.setItem('pokevault-binder-view-mode', nextMode) } catch { /* ignore */ }
  }
  const [showOwnership, setShowOwnership] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [cardSearch, setCardSearch] = useState('')
  const [sourceFilter, setSourceFilter] = useState('all')
  const [includePlaceholders, setIncludePlaceholders] = useState(false)
  const [trayLimit, setTrayLimit] = useState(240)
  const [pendingPlacement, setPendingPlacement] = useState(null)

  // Modals
  const [artworkModalOpen, setArtworkModalOpen] = useState(false)
  const [artworkManagerOpen, setArtworkManagerOpen] = useState(false)
  const [editingArtwork, setEditingArtwork] = useState(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportPaper, setExportPaper] = useState('a4')
  const [exportCutLines, setExportCutLines] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(null)
  const exportAbortRef = useRef(null)
  const coverGroupListId = useId()
  const [coverUploadName, setCoverUploadName] = useState('')
  const [coverUploadGroup, setCoverUploadGroup] = useState('')

  // Creation state (when no planner exists yet for this source)
  const [newName, setNewName] = useState(defaultTitle)
  const [newSizeId, setNewSizeId] = useState('3x3')
  const [newOuterColor, setNewOuterColor] = useState('#1e293b')
  const [newInsideColor, setNewInsideColor] = useState('#0f172a')
  const [newCover, setNewCover] = useState(() => defaultCoverFields())

  // Settings form state
  const [editName, setEditName] = useState('')
  const [editOuterColor, setEditOuterColor] = useState('#1e293b')
  const [editInsideColor, setEditInsideColor] = useState('#0f172a')
  const [editCover, setEditCover] = useState(() => defaultCoverFields())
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

  const { data: artworks = [] } = useQuery({
    queryKey: ['binder-planner-artworks'],
    queryFn: getBinderArtworks,
    enabled: !readOnly && (!planner || settingsOpen || artworkManagerOpen),
  })
  const artworkGroups = useMemo(() => extractArtworkGroups(artworks), [artworks])

  const uploadCoverMutation = useMutation({
    mutationFn: payload => uploadBinderArtwork(payload),
    onSuccess: uploaded => {
      queryClient.setQueryData(['binder-planner-artworks'], prev => [
        uploaded,
        ...(Array.isArray(prev) ? prev.filter(item => item.id !== uploaded.id) : []),
      ])
      queryClient.invalidateQueries({ queryKey: ['binder-planner-artworks'] })
      setCoverUploadName('')
      if (planner) {
        const nextCover = { ...editCover, cover_artwork_id: uploaded.id, cover_zoom: 1, cover_offset_x: 0, cover_offset_y: 0 }
        setEditCover(nextCover)
        updateMutation.mutate(
          {
            name: editName || planner.name,
            outer_color: editOuterColor,
            inside_color: editInsideColor,
            ...nextCover,
          },
          { onSuccess: () => toast.success(`Front cover "${uploaded.name}" uploaded and applied`) },
        )
      } else {
        setNewCover(prev => ({ ...prev, cover_artwork_id: uploaded.id, cover_zoom: 1, cover_offset_x: 0, cover_offset_y: 0 }))
        toast.success(`Cover "${uploaded.name}" uploaded to Artwork Library`)
      }
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  const setSpreadManually = nextOrUpdater => {
    if (autoOpenTimerRef.current) {
      window.clearTimeout(autoOpenTimerRef.current)
      autoOpenTimerRef.current = null
    }
    if (planner?.id) autoOpenHandledRef.current = planner.id
    setSpreadIndex(nextOrUpdater)
  }

  useEffect(() => {
    if (!planner) return
    setEditName(planner.name || defaultTitle)
    setEditOuterColor(planner.outer_color || '#1e293b')
    setEditInsideColor(planner.inside_color || '#0f172a')
    setEditCover({
      cover_artwork_id: planner.cover_artwork_id || null,
      cover_zoom: Number(planner.cover_zoom ?? 1),
      cover_offset_x: Number(planner.cover_offset_x ?? 0),
      cover_offset_y: Number(planner.cover_offset_y ?? 0),
      cover_logo_set_id: planner.cover_logo_set_id || null,
      cover_logo_url: planner.cover_logo_url || null,
      cover_logo_size: Number(planner.cover_logo_size ?? loadDefaultCoverLogoSize()),
      cover_logo_x: Number(planner.cover_logo_x ?? 0),
      cover_logo_y: Number(planner.cover_logo_y ?? 0),
      show_cover_title: planner.show_cover_title !== false,
    })
    const maxSpread = totalSpreads(planner.pages) - 1
    setSpreadIndex(prev => Math.min(prev, maxSpread))
  }, [
    planner?.id,
    planner?.pages,
    planner?.name,
    planner?.outer_color,
    planner?.inside_color,
    planner?.cover_artwork_id,
    planner?.cover_zoom,
    planner?.cover_offset_x,
    planner?.cover_offset_y,
    planner?.cover_logo_set_id,
    planner?.cover_logo_url,
    planner?.cover_logo_size,
    planner?.cover_logo_x,
    planner?.cover_logo_y,
    planner?.show_cover_title,
    defaultTitle,
  ])

  // Start closed on the front cover and auto-flip to Page 1 after 2 seconds (once per loaded binder).
  useEffect(() => {
    if (!planner?.id) return undefined
    if (autoOpenHandledRef.current === planner.id) return undefined
    setSpreadIndex(0)
    autoOpenTimerRef.current = window.setTimeout(() => {
      autoOpenHandledRef.current = planner.id
      autoOpenTimerRef.current = null
      setSpreadIndex(prev => (prev === 0 ? 1 : prev))
    }, 2000)
    return () => {
      if (autoOpenTimerRef.current) {
        window.clearTimeout(autoOpenTimerRef.current)
        autoOpenTimerRef.current = null
      }
    }
  }, [planner?.id])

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
      if (event.key === 'ArrowRight') setSpreadManually(prev => Math.min(maxSpread, prev + 1))
      else if (event.key === 'ArrowLeft') setSpreadManually(prev => Math.max(0, prev - 1))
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
      ...newCover,
      cover_artwork_id: newCover.cover_artwork_id || null,
      linked_sources: [{ kind: sourceKind, id: String(sourceId) }],
    }),
    onSuccess: created => {
      autoOpenHandledRef.current = null
      queryClient.setQueryData(queryKey, created)
      setSpreadIndex(0)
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

  const hasUnsavedAppearance = useMemo(() => {
    if (!planner) return false
    return (
      (editName || '') !== (planner.name || defaultTitle)
      || (editOuterColor || '#1e293b') !== (planner.outer_color || '#1e293b')
      || (editInsideColor || '#0f172a') !== (planner.inside_color || '#0f172a')
      || (editCover.cover_artwork_id || null) !== (planner.cover_artwork_id || null)
      || Math.abs(Number(editCover.cover_zoom ?? 1) - Number(planner.cover_zoom ?? 1)) > 0.001
      || Math.abs(Number(editCover.cover_offset_x ?? 0) - Number(planner.cover_offset_x ?? 0)) > 0.01
      || Math.abs(Number(editCover.cover_offset_y ?? 0) - Number(planner.cover_offset_y ?? 0)) > 0.01
      || (editCover.cover_logo_set_id || null) !== (planner.cover_logo_set_id || null)
      || (editCover.cover_logo_url || null) !== (planner.cover_logo_url || null)
      || Math.abs(Number(editCover.cover_logo_size ?? 55) - Number(planner.cover_logo_size ?? 55)) > 0.01
      || Math.abs(Number(editCover.cover_logo_x ?? 0) - Number(planner.cover_logo_x ?? 0)) > 0.01
      || Math.abs(Number(editCover.cover_logo_y ?? 0) - Number(planner.cover_logo_y ?? 0)) > 0.01
      || Boolean(editCover.show_cover_title !== false) !== Boolean(planner.show_cover_title !== false)
    )
  }, [planner, defaultTitle, editName, editOuterColor, editInsideColor, editCover])

  const buildAppearancePayload = (overrides = {}) => ({
    name: editName?.trim() || planner?.name || defaultTitle,
    outer_color: editOuterColor,
    inside_color: editInsideColor,
    ...editCover,
    cover_artwork_id: editCover.cover_artwork_id || null,
    ...overrides,
  })

  const handleCloseSettings = async () => {
    setResizeWarning(null)
    if (planner && hasUnsavedAppearance && !updateMutation.isPending) {
      try {
        await updateMutation.mutateAsync(buildAppearancePayload())
        toast.success('Binder appearance saved')
      } catch {
        return
      }
    }
    setSettingsOpen(false)
  }

  const displayedPlanner = useMemo(() => {
    if (!planner || !settingsOpen) return planner
    return {
      ...planner,
      name: editName || planner.name,
      outer_color: editOuterColor,
      inside_color: editInsideColor,
      ...editCover,
    }
  }, [planner, settingsOpen, editName, editOuterColor, editInsideColor, editCover])

  const ownershipByKey = useMemo(() => {
    const map = new Map()
    for (const card of cards) {
      map.set(card.item_key, card)
      if (card.legacy_item_key && !map.has(card.legacy_item_key)) {
        map.set(card.legacy_item_key, card)
      }
    }
    return map
  }, [cards])

  const placedCardKeys = useMemo(() => {
    const set = new Set()
    for (const item of planner?.placements || []) {
      const key = item.type === 'card' ? item.card_ref?.item_key : null
      if (!key) continue
      set.add(key)
      const matched = ownershipByKey.get(key)
      if (matched?.item_key) set.add(matched.item_key)
    }
    return set
  }, [planner?.placements, ownershipByKey])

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

  useEffect(() => {
    setTrayLimit(240)
  }, [cardSearch, sourceFilter, includePlaceholders, planner?.id])

  const unplacedCards = useMemo(() => {
    const needle = cardSearch.trim().toLowerCase()
    return cards.filter(card => {
      if (card.is_hidden) return false
      if (placedCardKeys.has(card.item_key)) return false
      if (card.is_placeholder && !includePlaceholders) return false
      if (sourceFilter !== 'all' && `${card.source_kind}:${card.source_id}` !== sourceFilter) return false
      if (!needle) return true
      return (
        String(card.name || '').toLowerCase().includes(needle) ||
        String(card.number || '').toLowerCase().includes(needle) ||
        String(card.variant_name || '').toLowerCase().includes(needle) ||
        String(card.source_label || '').toLowerCase().includes(needle)
      )
    })
  }, [cards, placedCardKeys, includePlaceholders, sourceFilter, cardSearch])

  const placedCardCount = useMemo(
    () => (planner?.placements || []).filter(item => item.type === 'card').length,
    [planner?.placements],
  )

  const artworkCount = useMemo(
    () => (planner?.placements || []).filter(item => item.type === 'artwork').length,
    [planner?.placements],
  )

  const commitPlacements = nextPlacements => {
    updateMutation.mutate({ placements: nextPlacements })
  }

  const handleAutoAdd = () => {
    if (!planner || readOnly) return
    const result = autoAddCardsInOrder(planner.placements, unplacedCards, {
      cols: planner.cols,
      rows: planner.rows,
      pages: planner.pages,
    })
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    if (!result.addedCount) {
      toast('No unplaced cards available to auto-add')
      return
    }
    setPendingPlacement(null)
    if (spreadIndex === 0) setSpreadManually(1)
    updateMutation.mutate(
      { placements: result.placements },
      {
        onSuccess: () => {
          toast.success(
            result.remainingCount > 0
              ? `Auto-added ${result.addedCount} cards in order (${result.remainingCount} remaining in tray)`
              : `Auto-added ${result.addedCount} card${result.addedCount === 1 ? '' : 's'} in order`,
          )
        },
      },
    )
  }

  const handleClearAllCards = async () => {
    if (!planner || readOnly || !placedCardCount) return
    const confirmed = await confirmDialog({
      title: 'Remove all placed cards',
      message: `Move all ${placedCardCount} placed card${placedCardCount === 1 ? '' : 's'} back to the unplaced tray?${artworkCount ? ' Placed artworks will stay in place.' : ''}`,
      confirmLabel: 'Remove all cards',
      destructive: true,
    })
    if (!confirmed) return
    setPendingPlacement(null)
    const remaining = (planner.placements || []).filter(item => item.type !== 'card')
    updateMutation.mutate(
      { placements: remaining },
      { onSuccess: () => toast.success('Removed all placed cards') },
    )
  }

  const handleShiftSelected = direction => {
    if (!planner || readOnly || !pendingPlacement?.id || pendingPlacement.type !== 'card') return
    const result = shiftCardsFromPlacement(planner.placements, pendingPlacement.id, direction, {
      cols: planner.cols,
      rows: planner.rows,
      pages: planner.pages,
    })
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    setPendingPlacement(result.movedTarget)
    const nextSpread = spreadForPage(result.movedTarget.page, planner.pages)
    if (nextSpread !== spreadIndex) setSpreadManually(nextSpread)
    commitPlacements(result.placements)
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
      if (existingPlacement && pendingPlacement.id && existingPlacement.id === pendingPlacement.id) {
        setPendingPlacement(null)
        return
      }
      handlePlaceItem(pendingPlacement, target)
      return
    }
    if (existingPlacement) {
      setPendingPlacement(existingPlacement)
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
    const selectedNewSize = sizes.find(item => item.id === newSizeId) || { cols: 3, rows: 3, pages: 40 }
    const newPreviewPlanner = {
      name: newName || defaultTitle,
      cols: selectedNewSize.cols,
      rows: selectedNewSize.rows,
      pages: selectedNewSize.pages,
      outer_color: newOuterColor,
      inside_color: newInsideColor,
      ...newCover,
    }
    const coverUploadControls = (
      <>
        <datalist id={coverGroupListId}>
          {artworkGroups.map(group => <option key={group} value={group} />)}
        </datalist>
        <div className="grid gap-2 sm:grid-cols-[1.1fr_1fr_auto]">
          <input
            type="text"
            maxLength={120}
            aria-label="Cover upload name"
            placeholder="Image name (optional)"
            className="input-sm text-xs"
            value={coverUploadName}
            onChange={event => setCoverUploadName(event.target.value)}
          />
          <input
            type="text"
            maxLength={60}
            list={coverGroupListId}
            aria-label="Cover upload group"
            placeholder="Group (optional, e.g. Covers)"
            className="input-sm text-xs"
            value={coverUploadGroup}
            onChange={event => setCoverUploadGroup(event.target.value)}
          />
          <label className="btn-secondary-sm cursor-pointer whitespace-nowrap text-xs">
            <Upload size={13} aria-hidden="true" />
            {uploadCoverMutation.isPending ? 'Uploading…' : 'Upload'}
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={event => {
                const file = event.target.files?.[0]
                if (file) {
                  uploadCoverMutation.mutate({
                    file,
                    name: coverUploadName.trim() || undefined,
                    group: coverUploadGroup.trim() || undefined,
                  })
                }
                event.target.value = ''
              }}
            />
          </label>
        </div>
      </>
    )
    return (
      <section className="mx-auto max-w-3xl space-y-4 rounded-2xl border border-border bg-bg-card p-5" aria-label="Create binder planner">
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
          <div className="sm:col-span-2">
            <BinderCoverStudio
              planner={newPreviewPlanner}
              artworks={artworks}
              onChange={patch => setNewCover(prev => ({ ...prev, ...patch }))}
              onCreateCoverLogo={() => navigate(`/logo-generator?mode=cover&title=${encodeURIComponent(newName || defaultTitle || '')}`)}
              onManageArtworks={() => setArtworkManagerOpen(true)}
              uploadSlot={coverUploadControls}
            />
          </div>
        </div>
        <button type="button" className="btn-primary w-full" disabled={createMutation.isPending} onClick={() => createMutation.mutate()}>
          {createMutation.isPending ? 'Creating…' : 'Create empty binder planner'}
        </button>
        <ArtworkManagerModal
          isOpen={artworkManagerOpen}
          onClose={() => setArtworkManagerOpen(false)}
          selectedArtworkId={newCover.cover_artwork_id || ''}
          onSelectArtwork={art => setNewCover(prev => ({ ...prev, cover_artwork_id: art.id, cover_zoom: 1, cover_offset_x: 0, cover_offset_y: 0 }))}
        />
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
            onClick={() => setSpreadManually(prev => Math.max(0, prev - 1))}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          <span className="min-w-36 text-center text-xs font-bold text-text-primary">{spreadLabel}</span>
          <button
            type="button"
            className="btn-ghost px-2 py-1.5"
            aria-label="Next spread"
            disabled={spreadIndex >= maxSpread}
            onClick={() => setSpreadManually(prev => Math.min(maxSpread, prev + 1))}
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
                if (value >= 1 && value <= planner.pages) setSpreadManually(spreadForPage(value, planner.pages))
              }}
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            size="sm"
            ariaLabel="Binder view mode"
            value={viewMode}
            onChange={handleChangeViewMode}
            options={[
              { value: '3d', label: '3D Book' },
              { value: '2d', label: '2D Flat' },
            ]}
          />
          <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-bg-elevated px-2.5 py-1.5 text-xs font-medium text-text-secondary">
            <Checkbox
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
              {placedCardCount === 0 ? (
                <button
                  type="button"
                  className="btn-secondary py-1.5 text-xs"
                  disabled={!unplacedCards.length || updateMutation.isPending}
                  onClick={handleAutoAdd}
                  title="Automatically fill the empty binder with cards in order"
                >
                  <Sparkles size={14} aria-hidden="true" /> Auto-add
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-secondary py-1.5 text-xs"
                  disabled={updateMutation.isPending}
                  onClick={handleClearAllCards}
                  title="Remove all placed cards back to the unplaced tray"
                >
                  <Trash2 size={14} aria-hidden="true" /> Clear cards
                </button>
              )}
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
              ? pendingPlacement.id
                ? `Selected ${pendingPlacement.span_cols}×${pendingPlacement.span_rows} artwork — click a pocket to move, or:`
                : `Ready to place ${pendingPlacement.span_cols}×${pendingPlacement.span_rows}${pendingPlacement.span_spread ? ' (2-page spread)' : ''} artwork — click a target pocket.`
              : pendingPlacement.id
                ? `Selected "${pendingPlacement.card_ref?.name || 'card'}" (Page ${pendingPlacement.page} · R${pendingPlacement.row + 1}C${pendingPlacement.col + 1}) — click a pocket to move/swap, or shift:`
                : `Selected "${pendingPlacement.card_ref?.name || 'card'}" — click a pocket to place or swap.`}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {pendingPlacement.id && pendingPlacement.type === 'artwork' && (
              <>
                <button
                  type="button"
                  className="btn-secondary px-2.5 py-1 text-xs"
                  onClick={() => {
                    setEditingArtwork(pendingPlacement)
                    setArtworkModalOpen(true)
                  }}
                >
                  <Pencil size={13} aria-hidden="true" /> Edit framing
                </button>
                <button
                  type="button"
                  className="btn-ghost px-2 py-1 text-xs text-brand-red hover:bg-brand-red/10"
                  disabled={updateMutation.isPending}
                  onClick={() => {
                    handleRemovePlacement(pendingPlacement.id)
                    setPendingPlacement(null)
                  }}
                >
                  <Trash2 size={13} aria-hidden="true" /> Remove artwork
                </button>
              </>
            )}
            {pendingPlacement.id && pendingPlacement.type === 'card' && (
              <>
                <button
                  type="button"
                  className="btn-secondary px-2.5 py-1 text-xs"
                  disabled={updateMutation.isPending}
                  onClick={() => handleShiftSelected('backward')}
                  title="Shift cards backward into the nearest empty pocket before this slot"
                >
                  <ArrowLeft size={13} aria-hidden="true" /> Shift back
                </button>
                <button
                  type="button"
                  className="btn-secondary px-2.5 py-1 text-xs"
                  disabled={updateMutation.isPending}
                  onClick={() => handleShiftSelected('forward')}
                  title="Shift this card and following cards forward into the next empty pocket"
                >
                  Shift forward <ArrowRight size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn-ghost px-2 py-1 text-xs text-brand-red hover:bg-brand-red/10"
                  disabled={updateMutation.isPending}
                  onClick={() => {
                    handleRemovePlacement(pendingPlacement.id)
                    setPendingPlacement(null)
                  }}
                >
                  <Trash2 size={13} aria-hidden="true" /> Remove card
                </button>
              </>
            )}
            <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setPendingPlacement(null)}>
              <X size={13} aria-hidden="true" /> Cancel
            </button>
          </div>
        </div>
      )}

      {/* Main stage: Flipbook + optional collapsible Card Tray */}
      <div className={`relative flex min-h-0 flex-col gap-3 lg:flex-row ${fullscreen ? 'flex-1 overflow-hidden' : 'flex-none lg:h-[min(78vh,780px)] lg:max-h-[min(78vh,780px)] lg:overflow-hidden'}`}>
        <div className={`relative min-w-0 overflow-hidden rounded-xl border border-border/60 bg-black/25 ${fullscreen ? 'min-h-[320px] flex-1' : 'h-[380px] w-full flex-none sm:h-[480px] lg:h-full lg:w-auto lg:flex-1'}`}>
          {viewMode === '2d' ? (
            <BinderFlatSpread
              planner={displayedPlanner}
              spreadIndex={spreadIndex}
              onChangeSpread={setSpreadManually}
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
          ) : (
            <BinderFlipBook
              planner={displayedPlanner}
              spreadIndex={spreadIndex}
              onChangeSpread={setSpreadManually}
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
          )}
        </div>

        {!readOnly && drawerOpen && (
          <aside
            aria-label="Unplaced cards tray"
            className="flex max-h-72 w-full shrink-0 flex-col gap-2.5 overflow-hidden rounded-xl border border-border bg-bg-card p-3 lg:h-full lg:max-h-full lg:w-80"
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
                <Checkbox
                  checked={includePlaceholders}
                  onChange={event => setIncludePlaceholders(event.target.checked)}
                />
                Show Pokédex placeholders (no preferred card)
              </label>
            )}
            <p className="text-[11px] text-text-muted">Drag a card onto a pocket, or click a card then click a pocket.</p>
            <div
              className="grid min-h-0 flex-1 grid-cols-2 gap-2 overflow-y-auto pr-1 content-start"
              onScroll={event => {
                const el = event.currentTarget
                if (unplacedCards.length > trayLimit && el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
                  setTrayLimit(prev => Math.min(unplacedCards.length, prev + 240))
                }
              }}
            >
              {unplacedCards.slice(0, trayLimit).map(card => {
                const cardOwned = !card.is_placeholder && Boolean(card.owned)
                return (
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
                      className="h-full w-full object-contain"
                    />
                    {showOwnership && (
                      <span
                        aria-label={cardOwned ? `${card.name} owned` : `${card.name} missing`}
                        className={`absolute right-1 top-1 inline-flex items-center rounded-full font-black text-black shadow ${
                          cardOwned ? 'bg-green p-0.5' : 'bg-yellow px-1 py-0.5 text-[8px]'
                        }`}
                      >
                        {cardOwned ? <Check size={9} strokeWidth={3} aria-hidden="true" /> : 'Missing'}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 truncate text-[10px] font-semibold text-text-primary" title={card.name}>{card.name}</p>
                  <p className="truncate text-[9px] text-text-muted" title={[card.number ? `#${card.number}` : '', card.variant_name || ''].filter(Boolean).join(' · ')}>
                    {[card.number ? `#${card.number}` : '', card.variant_name || '', card.is_placeholder ? 'Placeholder' : ''].filter(Boolean).join(' · ')}
                  </p>
                </div>
                )
              })}
              {unplacedCards.length > trayLimit && (
                <button
                  type="button"
                  className="btn-secondary col-span-2 py-1.5 text-xs"
                  onClick={() => setTrayLimit(unplacedCards.length)}
                >
                  Show all {unplacedCards.length} cards
                </button>
              )}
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
        <Modal isOpen={settingsOpen} onClose={handleCloseSettings} title="Binder Planner Settings" size="lg">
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
                <BinderCoverStudio
                  planner={{
                    ...planner,
                    name: editName || planner.name,
                    outer_color: editOuterColor,
                    inside_color: editInsideColor,
                    ...editCover,
                  }}
                  artworks={artworks}
                  onChange={patch => setEditCover(prev => ({ ...prev, ...patch }))}
                  onCreateCoverLogo={() => {
                    setSettingsOpen(false)
                    navigate(`/logo-generator?mode=cover&title=${encodeURIComponent(editName || planner?.name || '')}`)
                  }}
                  onManageArtworks={() => setArtworkManagerOpen(true)}
                  uploadSlot={(
                    <>
                      <datalist id={coverGroupListId}>
                        {artworkGroups.map(group => <option key={group} value={group} />)}
                      </datalist>
                      <div className="grid gap-2 sm:grid-cols-[1.1fr_1fr_auto]">
                        <input
                          type="text"
                          maxLength={120}
                          aria-label="Cover upload name"
                          placeholder="Image name (optional)"
                          className="input-sm text-xs"
                          value={coverUploadName}
                          onChange={event => setCoverUploadName(event.target.value)}
                        />
                        <input
                          type="text"
                          maxLength={60}
                          list={coverGroupListId}
                          aria-label="Cover upload group"
                          placeholder="Group (optional, e.g. Covers)"
                          className="input-sm text-xs"
                          value={coverUploadGroup}
                          onChange={event => setCoverUploadGroup(event.target.value)}
                        />
                        <label className="btn-secondary-sm cursor-pointer whitespace-nowrap text-xs">
                          <Upload size={13} aria-hidden="true" />
                          {uploadCoverMutation.isPending ? 'Uploading…' : 'Upload'}
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={event => {
                              const file = event.target.files?.[0]
                              if (file) {
                                uploadCoverMutation.mutate({
                                  file,
                                  name: coverUploadName.trim() || undefined,
                                  group: coverUploadGroup.trim() || undefined,
                                })
                              }
                              event.target.value = ''
                            }}
                          />
                        </label>
                      </div>
                    </>
                  )}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
                <button
                  type="button"
                  disabled={updateMutation.isPending}
                  className={hasUnsavedAppearance ? 'btn-primary text-xs' : 'btn-secondary text-xs'}
                  onClick={() => updateMutation.mutate(
                    buildAppearancePayload(),
                    { onSuccess: () => toast.success('Binder appearance saved') },
                  )}
                >
                  {updateMutation.isPending ? 'Saving…' : hasUnsavedAppearance ? 'Save appearance' : 'Appearance saved'}
                </button>
                {hasUnsavedAppearance && (
                  <span className="text-[11px] font-medium text-yellow">Unsaved front cover changes (also saved on Done)</span>
                )}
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

              {linkableSources && (() => {
                const allSources = [
                  ...(linkableSources.collections || []).map(item => ({ ...item, _group: 'Collections' })),
                  ...(linkableSources.binders || []).map(item => ({ ...item, _group: 'Binders' })),
                  ...(linkableSources.pokedex || []).map(item => ({ ...item, _group: 'Pokédex' })),
                ]
                return (
                  <SearchableCheckboxList
                    items={allSources}
                    selectedCount={(planner.linked_sources || []).length}
                    getSearchText={item => `${item.name || ''} ${item._group} ${item.claimed_by?.name || ''}`}
                    searchPlaceholder="Search collections, binders, or Pokédex…"
                    searchLabel="Search linked sources"
                    emptyMessage="No matching sources."
                  >
                    {(filteredSources, { isSearching }) => (
                      <div className="grid max-h-56 gap-3 overflow-y-auto pr-1 sm:grid-cols-3">
                        {['Collections', 'Binders', 'Pokédex']
                          .map(groupTitle => [groupTitle, filteredSources.filter(item => item._group === groupTitle)])
                          .filter(([, list]) => !isSearching || list.length > 0)
                          .map(([groupTitle, list]) => (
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
                                    className={`flex items-start gap-2 rounded-lg p-1 text-xs ${claimed ? 'opacity-50' : 'cursor-pointer hover:bg-bg-card'}`}
                                    title={claimed ? `Already linked to ${item.claimed_by.name}` : item.name}
                                  >
                                    <Checkbox
                                      checked={checked}
                                      disabled={claimed || updateMutation.isPending}
                                      onChange={() => handleToggleLinkedSource(item.kind, item.id)}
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
                  </SearchableCheckboxList>
                )
              })()}
            </div>

            {/* Portable .pokevault-binder.json Export / Import + Spread PNG */}
            <div className="space-y-2 rounded-xl border border-border bg-bg-elevated/40 p-3">
              <p className="text-xs font-bold text-text-primary">Portable Binder Plan File (.pokevault-binder.json)</p>
              <p className="text-[11px] text-text-secondary">
                Export this binder (including referenced artwork) to share or edit in the public Binder Planner, or import a <code className="font-mono text-[11px] text-text-primary">.pokevault-binder.json</code> file here.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  disabled={jsonBusy}
                  onClick={async () => {
                    setJsonBusy(true)
                    try {
                      const referencedIds = new Set()
                      if (planner.cover_artwork_id) referencedIds.add(String(planner.cover_artwork_id))
                      for (const pl of planner.placements || []) {
                        if (pl.type === 'artwork' && pl.artwork_id) referencedIds.add(String(pl.artwork_id))
                      }
                      const embeddedArtworks = []
                      for (const art of artworks) {
                        if (!referencedIds.has(String(art.id))) continue
                        try {
                          const resp = await fetch(`/api/binder-planner/artworks/${encodeURIComponent(art.id)}/image`)
                          if (!resp.ok) continue
                          const blob = await resp.blob()
                          const dataUrl = await new Promise((resolve, reject) => {
                            const reader = new FileReader()
                            reader.onload = () => resolve(String(reader.result || ''))
                            reader.onerror = () => reject(new Error('read failed'))
                            reader.readAsDataURL(blob)
                          })
                          embeddedArtworks.push({ ...art, data_url: dataUrl })
                        } catch { /* skip unreadable artwork */ }
                      }
                      const json = serializeBinderPlanFile({ planner, cards, artworks: embeddedArtworks })
                      const slug = String(planner.name || 'binder').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'binder'
                      triggerFileDownload(json, `${slug}.pokevault-binder.json`)
                      toast.success('Exported .pokevault-binder.json')
                    } catch (err) {
                      toast.error(err?.message || 'Could not export binder file')
                    } finally {
                      setJsonBusy(false)
                    }
                  }}
                >
                  <Download size={14} aria-hidden="true" /> Export .json
                </button>
                <input
                  ref={importPlanInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={async event => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (!file) return
                    setJsonBusy(true)
                    try {
                      const text = await file.text()
                      const imported = parseBinderPlanFile(text)
                      const idMap = new Map()
                      for (const art of imported.artworks || []) {
                        if (!art.data_url) continue
                        const resp = await fetch(art.data_url)
                        const blob = await resp.blob()
                        const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg'
                        const artFile = new File([blob], `${art.name || 'artwork'}.${ext}`, { type: blob.type || 'image/jpeg' })
                        const uploaded = await uploadBinderArtwork({ file: artFile, name: art.name, group: art.group || undefined })
                        idMap.set(String(art.id), String(uploaded.id))
                      }
                      const mappedPlacements = (imported.planner.placements || []).map(pl => (
                        pl.type === 'artwork'
                          ? { ...pl, artwork_id: idMap.get(String(pl.artwork_id)) || pl.artwork_id }
                          : pl
                      ))
                      const mappedCover = imported.planner.cover_artwork_id
                        ? (idMap.get(String(imported.planner.cover_artwork_id)) || null)
                        : null
                      await updateMutation.mutateAsync({
                        name: imported.planner.name,
                        cols: imported.planner.cols,
                        rows: imported.planner.rows,
                        pages: imported.planner.pages,
                        outer_color: imported.planner.outer_color,
                        inside_color: imported.planner.inside_color,
                        cover_artwork_id: mappedCover,
                        cover_zoom: imported.planner.cover_zoom,
                        cover_offset_x: imported.planner.cover_offset_x,
                        cover_offset_y: imported.planner.cover_offset_y,
                        cover_logo_set_id: imported.planner.cover_logo_set_id,
                        cover_logo_url: imported.planner.cover_logo_url,
                        cover_logo_size: imported.planner.cover_logo_size,
                        cover_logo_x: imported.planner.cover_logo_x,
                        cover_logo_y: imported.planner.cover_logo_y,
                        show_cover_title: imported.planner.show_cover_title,
                        placements: mappedPlacements,
                      })
                      queryClient.invalidateQueries({ queryKey: ['binder-planner-artworks'] })
                      toast.success(`Imported "${imported.planner.name}" into this binder planner`)
                    } catch (err) {
                      toast.error(getApiErrorMessage(err, 'Could not import binder plan file'))
                    } finally {
                      setJsonBusy(false)
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  disabled={jsonBusy || updateMutation.isPending}
                  onClick={() => importPlanInputRef.current?.click()}
                >
                  <Upload size={14} aria-hidden="true" /> Import .json
                </button>
                <button
                  type="button"
                  className="btn-ghost text-xs"
                  disabled={jsonBusy}
                  onClick={async () => {
                    try {
                      await downloadBinderSpreadPng({ planner, spreadIndex, ownershipByKey })
                      toast.success('Downloaded spread PNG')
                    } catch (err) {
                      toast.error(err?.message || 'Could not export spread PNG')
                    }
                  }}
                >
                  <ImageIcon size={14} aria-hidden="true" /> Export spread PNG
                </button>
              </div>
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
              <button type="button" className="btn-primary text-xs" disabled={updateMutation.isPending} onClick={handleCloseSettings}>
                {updateMutation.isPending ? 'Saving…' : hasUnsavedAppearance ? 'Save & Done' : 'Done'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Artwork Manager Modal */}
      {!readOnly && (
        <ArtworkManagerModal
          isOpen={artworkManagerOpen}
          onClose={() => setArtworkManagerOpen(false)}
          selectedArtworkId={editCover.cover_artwork_id || ''}
          onSelectArtwork={art => setEditCover(prev => ({ ...prev, cover_artwork_id: art.id, cover_zoom: 1, cover_offset_x: 0, cover_offset_y: 0 }))}
        />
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
              <Checkbox checked={exportCutLines} onChange={event => setExportCutLines(event.target.checked)} disabled={exporting} />
              Draw rounded card cut guides (63×88 mm)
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

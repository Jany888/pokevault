import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Download,
  FileText,
  Image as ImageIcon,
  Layers,
  Library,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Settings2,
  ShoppingCart,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import toast from 'react-hot-toast'
import {
  getApiErrorMessage,
  getOfficialCollection,
  getOfficialCollectionLanguages,
  getOfficialCollections,
  resolveProxyDecklist,
  searchProxyCards,
} from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { useShoppingCart } from '../contexts/ShoppingCartContext'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { resolveChecklistImageUrl } from '../utils/imageUrl'
import { TCGDEX_LANGUAGES } from '../utils/tcgdexLanguages'
import { addProxyItems, formatProxyDecklist, loadProxyDraft, saveProxyDraft } from '../utils/proxyBuilder'
import { downloadBinderArtworkPdf } from '../utils/binderArtworkPdf'
import {
  autoAddCardsInOrder,
  placeOrSwapPlacement,
  previewResizeOverflow,
  shiftCardsFromPlacement,
  spreadForPage,
  spreadPages,
  totalSpreads,
} from '../utils/binderPlannerGrid'
import {
  createDefaultLocalBinderState,
  deleteBinderPageSheet,
  downloadBinderSpreadPng,
  insertBinderPageSheet,
  loadLocalBinderState,
  parseBinderPlanFile,
  PUBLIC_BINDER_SIZES,
  saveLocalBinderState,
  serializeBinderPlanFile,
  swapBinderPages,
  triggerFileDownload,
} from '../utils/binderLocalStore'
import BinderFlipBook from '../components/binder-planner/BinderFlipBook'
import BinderFlatSpread from '../components/binder-planner/BinderFlatSpread'
import LocalArtworkModal from '../components/binder-planner/LocalArtworkModal'
import PublicToolDisabledNotice from '../components/tools/PublicToolDisabledNotice'
import Checkbox from '../components/ui/Checkbox'
import LoadingIndicator from '../components/ui/LoadingIndicator'
import Modal from '../components/ui/Modal'
import SearchableSelect from '../components/ui/SearchableSelect'

const COLOR_SWATCHES = ['#1e293b', '#0f172a', '#7f1d1d', '#14532d', '#1e3a8a', '#4c1d95', '#78350f', '#18181b', '#f8fafc']

export default function PublicBinderPlannerPage() {
  const { user } = useAuth()
  const { settings } = useSettings()
  if (!user && settings.public_binder_planner_enabled === 'false') {
    return <PublicToolDisabledNotice title="Binder / Page Planner" />
  }
  return <PublicBinderPlannerInner />
}

function PublicBinderPlannerInner() {
  const navigate = useNavigate()
  const cart = useShoppingCart()
  const confirm = useConfirmDialog()
  const importPlanRef = useRef(null)

  const [state, setState] = useState(createDefaultLocalBinderState)
  const [hydrated, setHydrated] = useState(false)
  const [spreadIndex, setSpreadIndex] = useState(1) // Open right on Page 1 for immediate editing
  const [viewMode, setViewMode] = useState(() => {
    try {
      const saved = localStorage.getItem('pokevault-binder-view-mode')
      if (saved === '2d' || saved === '3d') return saved
    } catch { /* ignore */ }
    return typeof window !== 'undefined' && window.innerWidth < 768 ? '2d' : '3d'
  })
  const [moreExportsOpen, setMoreExportsOpen] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(true)
  const [cardSearch, setCardSearch] = useState('')
  const [pendingPlacement, setPendingPlacement] = useState(null)

  // Modals
  const [addCardsOpen, setAddCardsOpen] = useState(false)
  const [artworkModalOpen, setArtworkModalOpen] = useState(false)
  const [editingArtwork, setEditingArtwork] = useState(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pagesModalOpen, setPagesModalOpen] = useState(false)
  const [swapPageA, setSwapPageA] = useState(1)
  const [swapPageB, setSwapPageB] = useState(2)
  const [exportPdfOpen, setExportPdfOpen] = useState(false)
  const [exportPaper, setExportPaper] = useState('a4')
  const [exportCutLines, setExportCutLines] = useState(true)
  const [exportingPdf, setExportingPdf] = useState(false)
  const [exportingPng, setExportingPng] = useState(false)

  useEffect(() => {
    let cancelled = false
    loadLocalBinderState().then(loaded => {
      if (!cancelled) {
        setState(loaded)
        setHydrated(true)
      }
    })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!hydrated) return
    saveLocalBinderState(state)
  }, [state, hydrated])

  const { planner, cards, artworks } = state
  const maxSpread = totalSpreads(planner.pages) - 1
  const currentSpread = spreadPages(Math.min(spreadIndex, maxSpread), planner.pages)

  const artworkUrlMap = useMemo(() => {
    const map = new Map()
    for (const art of artworks) map.set(art.id, art.data_url)
    return map
  }, [artworks])

  const resolveArtworkUrl = useCallback(id => (id ? artworkUrlMap.get(String(id)) || null : null), [artworkUrlMap])

  const ownershipByKey = useMemo(() => {
    const map = new Map()
    for (const c of cards) map.set(c.item_key, c)
    return map
  }, [cards])

  const placedKeys = useMemo(() => {
    const set = new Set()
    for (const pl of planner.placements || []) {
      if (pl.type === 'card' && pl.card_ref?.item_key) set.add(pl.card_ref.item_key)
    }
    return set
  }, [planner.placements])

  const unplacedCards = useMemo(() => {
    const q = cardSearch.trim().toLowerCase()
    return cards.filter(c => {
      if (placedKeys.has(c.item_key)) return false
      if (!q) return true
      return `${c.name || ''} ${c.number || ''} ${c.set_name || ''} ${c.variant_name || ''}`.toLowerCase().includes(q)
    })
  }, [cards, placedKeys, cardSearch])

  const placedCardCount = useMemo(
    () => (planner.placements || []).filter(item => item.type === 'card').length,
    [planner.placements],
  )
  const artworkCount = useMemo(
    () => (planner.placements || []).filter(item => item.type === 'artwork').length,
    [planner.placements],
  )

  const updatePlanner = useCallback(updater => {
    setState(prev => ({
      ...prev,
      planner: typeof updater === 'function' ? updater(prev.planner) : { ...prev.planner, ...updater },
    }))
  }, [])

  const handleChangeViewMode = nextMode => {
    setViewMode(nextMode)
    try { localStorage.setItem('pokevault-binder-view-mode', nextMode) } catch { /* ignore */ }
  }

  // Add cards to local tray (and optionally auto-fill empty slots)
  const addCardsToTray = useCallback((incoming, { autoFill = false } = {}) => {
    if (!incoming?.length) return
    setState(prev => {
      const existingKeys = new Set(prev.cards.map(c => c.item_key))
      const fresh = []
      for (let i = 0; i < incoming.length; i++) {
        const item = incoming[i]
        let key = item.item_key
        if (existingKeys.has(key)) {
          key = `${key}#${Date.now().toString(36)}_${i}`
        }
        existingKeys.add(key)
        fresh.push({ ...item, item_key: key })
      }
      const nextCards = [...prev.cards, ...fresh]
      if (!autoFill) {
        return { ...prev, cards: nextCards }
      }
      // Place newly added cards into next available empty pockets
      let placements = [...(prev.planner.placements || [])]
      const { cols, rows, pages } = prev.planner
      const freshRes = placements.some(p => p.type === 'card')
        ? (() => {
            // Fill empty pockets sequentially for appended cards
            let idx = 0
            for (let page = 1; page <= pages && idx < fresh.length; page++) {
              for (let row = 0; row < rows && idx < fresh.length; row++) {
                for (let col = 0; col < cols && idx < fresh.length; col++) {
                  const res = placeOrSwapPlacement(
                    placements,
                    { type: 'card', span_cols: 1, span_rows: 1, span_spread: false, card_ref: fresh[idx] },
                    { page, row, col },
                    { cols, rows, pages },
                  )
                  if (res.ok) {
                    placements = res.placements
                    idx++
                  }
                }
              }
            }
            return { placements, addedCount: idx }
          })()
        : autoAddCardsInOrder(placements, fresh, { cols, rows, pages })
      return {
        ...prev,
        cards: nextCards,
        planner: { ...prev.planner, placements: freshRes.placements || placements },
      }
    })
  }, [])

  const applyPlacement = (incoming, target) => {
    const res = placeOrSwapPlacement(planner.placements || [], incoming, target, {
      cols: planner.cols,
      rows: planner.rows,
      pages: planner.pages,
    })
    if (!res.ok) {
      toast.error(res.error)
      return false
    }
    updatePlanner({ placements: res.placements })
    setPendingPlacement(null)
    return true
  }

  const handleDropAt = (event, target) => {
    try {
      const raw = event.dataTransfer?.getData('application/x-pokevault-binder')
      if (!raw) return
      const payload = JSON.parse(raw)
      if (payload.kind === 'placement' && payload.placement) {
        applyPlacement(payload.placement, target)
      } else if (payload.kind === 'card' && payload.card) {
        applyPlacement({
          type: 'card',
          span_cols: 1,
          span_rows: 1,
          span_spread: false,
          card_ref: payload.card,
        }, target)
      }
    } catch { /* ignore invalid drag payloads */ }
  }

  const handleSlotClick = (target, existingPlacement) => {
    if (pendingPlacement) {
      if (existingPlacement?.id && pendingPlacement.id === existingPlacement.id) {
        setPendingPlacement(null)
        return
      }
      applyPlacement(pendingPlacement, target)
      return
    }
    if (existingPlacement) {
      setPendingPlacement(existingPlacement)
    }
  }

  const handleRemovePlacement = placementId => {
    updatePlanner(prev => ({
      ...prev,
      placements: (prev.placements || []).filter(item => item.id !== placementId),
    }))
    if (pendingPlacement?.id === placementId) setPendingPlacement(null)
  }

  const handleShiftSelected = direction => {
    if (!pendingPlacement?.id) return
    const res = shiftCardsFromPlacement(planner.placements || [], pendingPlacement.id, direction, {
      cols: planner.cols,
      rows: planner.rows,
      pages: planner.pages,
    })
    if (!res.ok) {
      toast.error(res.error)
      return
    }
    updatePlanner({ placements: res.placements })
    setPendingPlacement(res.movedTarget)
  }

  const handleAutoAdd = () => {
    const res = autoAddCardsInOrder(planner.placements || [], unplacedCards, {
      cols: planner.cols,
      rows: planner.rows,
      pages: planner.pages,
    })
    if (!res.ok) {
      toast.error(res.error)
      return
    }
    updatePlanner({ placements: res.placements })
    toast.success(`Placed ${res.addedCount} cards in order${res.remainingCount ? ` (${res.remainingCount} did not fit)` : ''}`)
  }

  const handleClearCards = async () => {
    const ok = await confirm({
      title: 'Clear placed cards?',
      message: 'Move all placed cards back into the tray? Placed artworks will stay in place.',
      confirmLabel: 'Clear placed cards',
      destructive: true,
    })
    if (!ok) return
    updatePlanner(prev => ({ ...prev, placements: (prev.placements || []).filter(item => item.type !== 'card') }))
    setPendingPlacement(null)
  }

  const handleResizePreset = preset => {
    const preview = previewResizeOverflow(planner.placements || [], preset.cols, preset.rows, preset.pages)
    if (preview.overflowCount > 0 && !window.confirm(`Resizing to ${preset.name} will unplace ${preview.overflowCount} item(s) that do not fit. Continue?`)) {
      return
    }
    updatePlanner({
      size_id: preset.id,
      cols: preset.cols,
      rows: preset.rows,
      pages: preset.pages,
      placements: preview.kept,
    })
    setSpreadIndex(prev => Math.min(prev, totalSpreads(preset.pages) - 1))
    toast.success(`Updated binder to ${preset.name}`)
  }

  const handleCustomPages = nextPagesRaw => {
    let nextPages = Math.max(2, Math.min(200, Math.round(Number(nextPagesRaw) || 2)))
    if (nextPages % 2 !== 0) nextPages += 1
    const preview = previewResizeOverflow(planner.placements || [], planner.cols, planner.rows, nextPages)
    if (preview.overflowCount > 0 && !window.confirm(`Reducing to ${nextPages} pages will remove ${preview.overflowCount} placement(s) on removed pages. Continue?`)) {
      return
    }
    updatePlanner({ pages: nextPages, placements: preview.kept })
    setSpreadIndex(prev => Math.min(prev, totalSpreads(nextPages) - 1))
  }

  const handleExportJson = () => {
    const json = serializeBinderPlanFile(state)
    const slug = String(planner.name || 'binder-plan').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'binder-plan'
    triggerFileDownload(json, `${slug}.pokevault-binder.json`)
    toast.success('Exported .pokevault-binder.json (includes local artwork)')
  }

  const handleImportJson = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const imported = parseBinderPlanFile(text)
      setState(imported)
      setSpreadIndex(1)
      setPendingPlacement(null)
      toast.success(`Imported "${imported.planner.name}" (${imported.planner.placements.length} placements, ${imported.artworks.length} artworks)`)
    } catch (error) {
      toast.error(error?.message || 'Could not import binder plan file')
    }
  }

  const handleExportSpreadPng = async () => {
    setExportingPng(true)
    try {
      await downloadBinderSpreadPng({ planner, spreadIndex, ownershipByKey, resolveArtworkUrl })
      toast.success('Downloaded current spread as PNG')
    } catch (error) {
      toast.error(error?.message || 'Could not export PNG')
    } finally {
      setExportingPng(false)
    }
  }

  const handleExportArtPdf = async () => {
    setExportingPdf(true)
    try {
      await downloadBinderArtworkPdf({
        planner,
        paper: exportPaper,
        cutLines: exportCutLines,
        resolveArtworkUrl,
      })
      toast.success('Downloaded artwork cards PDF')
      setExportPdfOpen(false)
    } catch (error) {
      toast.error(error?.message || 'Could not export artwork PDF')
    } finally {
      setExportingPdf(false)
    }
  }

  const collectPlannedCardEntries = () => {
    const placedCards = (planner.placements || [])
      .filter(pl => pl.type === 'card' && pl.card_ref?.card_id)
      .sort((a, b) => (a.page - b.page) || (a.row - b.row) || (a.col - b.col))
      .map(pl => pl.card_ref)
    return placedCards.length ? placedCards : cards.filter(c => c.card_id)
  }

  const handleSendToProxies = () => {
    const list = collectPlannedCardEntries()
    if (!list.length) {
      toast('Add cards to your binder first')
      return
    }
    const current = loadProxyDraft()
    const { items: next, added, updated } = addProxyItems(current, list.map(c => ({
      card_id: c.card_id,
      variant_key: c.variant_key || 'normal',
      variant: c.variant_name || 'Normal',
      image_url: c.image || null,
      copies: 1,
      card: {
        id: c.card_id,
        name: c.name,
        number: c.number || '',
        set_id: c.set_id || '',
        set_ref: c.set_name ? { id: c.set_id || '', name: c.set_name, abbreviation: c.set_abbreviation || null } : null,
        images_small: c.image || null,
        images_large: c.image || null,
      },
    })), { incrementExisting: true })
    saveProxyDraft(next)
    toast.success(`Sent ${added + updated} card${added + updated === 1 ? '' : 's'} to Proxy Generator`)
    navigate('/proxies')
  }

  const handleExportDecklistTxt = () => {
    const list = collectPlannedCardEntries()
    if (!list.length) {
      toast('Add cards to your binder first')
      return
    }
    const grouped = new Map()
    for (const c of list) {
      const k = `${c.card_id}:${c.variant_key || 'normal'}`
      const existing = grouped.get(k)
      if (existing) existing.copies += 1
      else grouped.set(k, {
        card_id: c.card_id,
        variant_key: c.variant_key || 'normal',
        variant: c.variant_name || 'Normal',
        copies: 1,
        excluded: false,
        card: {
          id: c.card_id,
          name: c.name,
          number: c.number || '',
          set_id: c.set_id || '',
          set_ref: c.set_name ? { id: c.set_id || '', name: c.set_name, abbreviation: c.set_abbreviation || null } : null,
        },
      })
    }
    const txt = formatProxyDecklist(Array.from(grouped.values()), { includeVariants: true })
    const slug = String(planner.name || 'binder').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'binder'
    triggerFileDownload(txt, `${slug}-cards.txt`, 'text/plain;charset=utf-8')
    toast.success('Exported binder card list (.txt)')
  }

  const handleSendToCart = async () => {
    const list = collectPlannedCardEntries()
    if (!list.length) {
      toast('Add cards to your binder first')
      return
    }
    if (!cart?.change) {
      toast.error('Shopping Cart is unavailable')
      return
    }
    const grouped = new Map()
    for (const c of list) {
      const key = `${c.card_id}:${c.variant_key || 'normal'}`
      const hit = grouped.get(key)
      if (hit) hit.quantity += 1
      else grouped.set(key, { card_id: c.card_id, variant_key: c.variant_key || 'normal', quantity: 1, kind: 'raw' })
    }
    await cart.change(prev => {
      const next = [...(prev || [])]
      for (const add of grouped.values()) {
        const idx = next.findIndex(item => item.card_id === add.card_id && item.variant_key === add.variant_key && (item.kind || 'raw') === 'raw')
        if (idx >= 0) next[idx] = { ...next[idx], quantity: (Number(next[idx].quantity) || 1) + add.quantity }
        else next.push(add)
      }
      return next
    })
    toast.success(`Added ${grouped.size} unique card${grouped.size === 1 ? '' : 's'} to Shopping Cart`)
    navigate('/cart')
  }

  const spreadLabel = currentSpread.kind === 'front-cover'
    ? 'Front Cover'
    : currentSpread.kind === 'back-cover'
      ? 'Back Cover'
      : currentSpread.kind === 'first-page'
        ? `Page 1 of ${planner.pages}`
        : currentSpread.kind === 'last-page'
          ? `Page ${planner.pages} of ${planner.pages}`
          : `Pages ${currentSpread.left}–${currentSpread.right} of ${planner.pages}`

  const stageProps = {
    planner,
    spreadIndex: Math.min(spreadIndex, maxSpread),
    onChangeSpread: setSpreadIndex,
    ownershipByKey,
    showOwnership: false,
    readOnly: false,
    fullscreen,
    pendingPlacement,
    onDropAt: handleDropAt,
    onSlotClick: handleSlotClick,
    onRemovePlacement: handleRemovePlacement,
    onEditArtwork: pl => { setEditingArtwork(pl); setArtworkModalOpen(true) },
    resolveArtworkUrl,
  }

  return (
    <div className={fullscreen ? 'fixed inset-0 z-50 flex flex-col gap-3 bg-bg p-3 sm:p-5' : 'mx-auto w-full max-w-7xl space-y-4 px-4 pb-16 pt-4 sm:px-6'}>
      {!fullscreen && (
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="flex items-center gap-2 text-xl font-black tracking-tight text-text-primary sm:text-2xl">
                <BookOpen size={22} className="text-brand-red" aria-hidden="true" />
                {planner.name}
              </h1>
              <span className="rounded-full border border-border bg-bg-elevated px-2.5 py-0.5 text-[11px] font-semibold text-text-secondary">
                Browser-only · zero server storage
              </span>
            </div>
            <p className="text-xs text-text-secondary">
              Plan {planner.cols}×{planner.rows} binder pages in 3D or 2D, add cards from Search, Official Sets, or Decklists, frame local artwork, and export .pokevault-binder.json, spread PNGs, printable PDFs, Proxies, or Cart.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <input ref={importPlanRef} type="file" accept=".json,application/json" className="hidden" onChange={handleImportJson} />
            <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" onClick={() => importPlanRef.current?.click()}>
              <Upload size={13} aria-hidden="true" /> Import .json
            </button>
            <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" onClick={handleExportJson}>
              <Download size={13} aria-hidden="true" /> Export .json
            </button>
            <button
              type="button"
              className="btn-ghost border border-border px-2.5 py-1.5 text-xs sm:hidden"
              aria-expanded={moreExportsOpen}
              onClick={() => setMoreExportsOpen(prev => !prev)}
            >
              More <ChevronDown size={13} className={`transition-transform ${moreExportsOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            <div className={`${moreExportsOpen ? 'flex w-full flex-wrap items-center gap-1.5 pt-1' : 'hidden'} sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-1.5 sm:pt-0`}>
              <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" disabled={exportingPng} onClick={handleExportSpreadPng}>
                <ImageIcon size={13} aria-hidden="true" /> {exportingPng ? 'Rendering…' : 'Spread PNG'}
              </button>
              <button type="button" className="btn-ghost border border-border px-2.5 py-1.5 text-xs" onClick={handleExportDecklistTxt}>
                <FileText size={13} aria-hidden="true" /> .txt
              </button>
              <button type="button" className="btn-ghost border border-border px-2.5 py-1.5 text-xs" onClick={handleSendToProxies}>
                <Printer size={13} aria-hidden="true" /> Proxies
              </button>
              <button type="button" className="btn-ghost border border-border px-2.5 py-1.5 text-xs" onClick={handleSendToCart}>
                <ShoppingCart size={13} aria-hidden="true" /> Cart
              </button>
            </div>
          </div>
        </header>
      )}

      {/* Main Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-bg-card px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className="btn-ghost p-1.5"
            aria-label="Previous spread"
            disabled={spreadIndex <= 0}
            onClick={() => setSpreadIndex(prev => Math.max(0, prev - 1))}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          <span className="min-w-[8.5rem] text-center text-xs font-bold text-text-primary">{spreadLabel}</span>
          <button
            type="button"
            className="btn-ghost p-1.5"
            aria-label="Next spread"
            disabled={spreadIndex >= maxSpread}
            onClick={() => setSpreadIndex(prev => Math.min(maxSpread, prev + 1))}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
          <label className="hidden items-center gap-1 text-xs text-text-muted sm:inline-flex">
            <span>Page</span>
            <input
              type="number"
              min="1"
              max={planner.pages}
              className="input h-7 w-14 py-0 text-center text-xs tabular-nums"
              placeholder="1"
              onChange={event => {
                const v = Number(event.target.value)
                if (v >= 1 && v <= planner.pages) setSpreadIndex(spreadForPage(v, planner.pages))
              }}
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-border bg-bg-elevated p-0.5" role="group" aria-label="Binder view mode">
            {[['3d', '3D Book'], ['2d', '2D Flat']].map(([modeKey, label]) => (
              <button
                key={modeKey}
                type="button"
                aria-pressed={viewMode === modeKey}
                onClick={() => handleChangeViewMode(modeKey)}
                className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
                  viewMode === modeKey ? 'bg-brand-red text-white' : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button type="button" className="btn-primary px-2.5 py-1.5 text-xs" onClick={() => setAddCardsOpen(true)}>
            <Plus size={13} aria-hidden="true" /> Add cards
          </button>
          <button
            type="button"
            className={drawerOpen ? 'btn-secondary ring-1 ring-brand-red/40 px-2.5 py-1.5 text-xs' : 'btn-secondary px-2.5 py-1.5 text-xs'}
            onClick={() => setDrawerOpen(prev => !prev)}
          >
            <Layers size={13} aria-hidden="true" /> Tray ({unplacedCards.length})
          </button>
          {placedCardCount === 0 ? (
            <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" disabled={!unplacedCards.length} onClick={handleAutoAdd}>
              <Sparkles size={13} aria-hidden="true" /> Auto-fill
            </button>
          ) : (
            <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" onClick={handleClearCards}>
              <Trash2 size={13} aria-hidden="true" /> Clear cards
            </button>
          )}
          <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" onClick={() => { setEditingArtwork(null); setArtworkModalOpen(true) }}>
            <ImageIcon size={13} aria-hidden="true" /> Artwork
          </button>
          <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" disabled={!artworkCount} onClick={() => setExportPdfOpen(true)}>
            <Download size={13} aria-hidden="true" /> Art PDF
          </button>
          <button type="button" className="btn-ghost px-2 py-1.5 text-xs" onClick={() => setPagesModalOpen(true)}>
            Pages
          </button>
          <button type="button" className="btn-ghost px-2 py-1.5 text-xs" onClick={() => setSettingsOpen(true)}>
            <Settings2 size={14} aria-hidden="true" /> Settings
          </button>
          <button type="button" className="btn-ghost px-2 py-1.5 text-xs" aria-label={fullscreen ? 'Exit full screen' : 'Full screen'} onClick={() => setFullscreen(prev => !prev)}>
            {fullscreen ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {/* Selected / Pending placement bar */}
      {pendingPlacement && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand-red/40 bg-brand-red/10 px-3 py-2 text-xs text-text-primary">
          <span>
            {pendingPlacement.type === 'artwork'
              ? pendingPlacement.id
                ? `Selected ${pendingPlacement.span_cols}×${pendingPlacement.span_rows} artwork — click a pocket to move, or edit:`
                : `Ready to place ${pendingPlacement.span_cols}×${pendingPlacement.span_rows}${pendingPlacement.span_spread ? ' (2-page spread)' : ''} artwork — click any pocket.`
              : pendingPlacement.id
                ? `Selected "${pendingPlacement.card_ref?.name}" (Page ${pendingPlacement.page}) — click a pocket to swap/move, or shift:`
                : `Selected "${pendingPlacement.card_ref?.name}" — click any empty pocket to place.`}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {pendingPlacement.id && pendingPlacement.type === 'artwork' && (
              <>
                <button type="button" className="btn-secondary px-2 py-1 text-xs" onClick={() => { setEditingArtwork(pendingPlacement); setArtworkModalOpen(true) }}>
                  <Pencil size={12} /> Framing
                </button>
                <button type="button" className="btn-ghost px-2 py-1 text-xs text-brand-red" onClick={() => handleRemovePlacement(pendingPlacement.id)}>
                  <Trash2 size={12} /> Remove
                </button>
              </>
            )}
            {pendingPlacement.id && pendingPlacement.type === 'card' && (
              <>
                <button type="button" className="btn-secondary px-2 py-1 text-xs" onClick={() => handleShiftSelected('backward')}>
                  <ArrowLeft size={12} /> Shift back
                </button>
                <button type="button" className="btn-secondary px-2 py-1 text-xs" onClick={() => handleShiftSelected('forward')}>
                  Shift forward <ArrowRight size={12} />
                </button>
                <button type="button" className="btn-ghost px-2 py-1 text-xs text-brand-red" onClick={() => handleRemovePlacement(pendingPlacement.id)}>
                  <Trash2 size={12} /> Remove
                </button>
              </>
            )}
            <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setPendingPlacement(null)}>
              <X size={12} /> Cancel
            </button>
          </div>
        </div>
      )}

      {/* Main Stage + Tray */}
      <div className={`relative flex min-h-0 flex-col gap-3 lg:flex-row ${fullscreen ? 'flex-1 overflow-hidden' : 'lg:h-[min(76vh,760px)]'}`}>
        <div className={`relative min-w-0 overflow-hidden rounded-xl border border-border/60 bg-black/25 ${fullscreen ? 'min-h-[320px] flex-1' : 'h-[400px] w-full flex-none sm:h-[500px] lg:h-full lg:w-auto lg:flex-1'}`}>
          {viewMode === '2d' ? <BinderFlatSpread {...stageProps} /> : <BinderFlipBook {...stageProps} />}
        </div>

        {drawerOpen && (
          <aside aria-label="Unplaced card tray" className="flex w-full flex-col rounded-xl border border-border bg-bg-card p-3 lg:w-72 lg:shrink-0">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs font-extrabold text-text-primary">Card Tray ({unplacedCards.length})</p>
              <button type="button" className="btn-ghost px-2 py-0.5 text-[11px]" onClick={() => setAddCardsOpen(true)}>
                <Plus size={12} /> Add
              </button>
            </div>
            <input
              type="search"
              className="input mb-2 h-8 w-full py-0 text-xs"
              placeholder="Filter tray cards…"
              value={cardSearch}
              onChange={event => setCardSearch(event.target.value)}
            />
            {unplacedCards.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border p-4 text-center text-xs text-text-muted">
                <p>{cards.length === 0 ? 'Your binder tray is empty.' : 'All tray cards are placed!'}</p>
                <button type="button" className="btn-primary text-xs" onClick={() => setAddCardsOpen(true)}>
                  <Plus size={13} /> Add cards
                </button>
              </div>
            ) : (
              <div className="grid max-h-[340px] flex-1 grid-cols-3 gap-2 overflow-y-auto pr-1 lg:max-h-none lg:grid-cols-2">
                {unplacedCards.map(card => {
                  const isSelected = !pendingPlacement?.id && pendingPlacement?.card_ref?.item_key === card.item_key
                  return (
                    <div
                      key={card.item_key}
                      draggable
                      onDragStart={event => {
                        event.dataTransfer.effectAllowed = 'copyMove'
                        event.dataTransfer.setData('application/x-pokevault-binder', JSON.stringify({ kind: 'card', card }))
                      }}
                      onClick={() => setPendingPlacement(isSelected ? null : {
                        type: 'card',
                        span_cols: 1,
                        span_rows: 1,
                        span_spread: false,
                        card_ref: card,
                      })}
                      className={`group relative cursor-pointer rounded-lg border p-1 transition-colors ${
                        isSelected ? 'border-brand-red bg-brand-red/15' : 'border-border bg-bg-elevated/40 hover:border-brand-red/60'
                      }`}
                      title={`${card.name}${card.number ? ` #${card.number}` : ''}${card.variant_name ? ` · ${card.variant_name}` : ''} — click or drag into a pocket`}
                    >
                      <img src={card.image || '/pokeball.svg'} alt={card.name} loading="lazy" className="aspect-[63/88] w-full rounded object-contain" />
                      <p className="mt-1 truncate text-[10px] font-semibold text-text-primary">{card.name}</p>
                      <button
                        type="button"
                        aria-label={`Remove ${card.name} from tray`}
                        onClick={event => {
                          event.stopPropagation()
                          setState(prev => ({ ...prev, cards: prev.cards.filter(c => c.item_key !== card.item_key) }))
                        }}
                        className="absolute right-1 top-1 grid size-5 place-items-center rounded bg-black/75 text-white opacity-0 group-hover:opacity-100 hover:bg-brand-red"
                      >
                        <Trash2 size={10} />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Add Cards Modal (Card Search / Official Set / Paste Decklist) */}
      {addCardsOpen && (
        <BinderAddCardsModal
          onAddCards={addCardsToTray}
          onClose={() => setAddCardsOpen(false)}
        />
      )}

      {/* Client-Only Local Artwork Modal */}
      <LocalArtworkModal
        isOpen={artworkModalOpen}
        onClose={() => { setArtworkModalOpen(false); setEditingArtwork(null) }}
        planner={planner}
        artworks={artworks}
        editingPlacement={editingArtwork}
        onAddArtwork={art => setState(prev => ({ ...prev, artworks: [art, ...prev.artworks] }))}
        onDeleteArtwork={artId => {
          setState(prev => ({
            ...prev,
            artworks: prev.artworks.filter(a => a.id !== artId),
            planner: {
              ...prev.planner,
              cover_artwork_id: prev.planner.cover_artwork_id === artId ? null : prev.planner.cover_artwork_id,
              placements: (prev.planner.placements || []).filter(pl => !(pl.type === 'artwork' && pl.artwork_id === artId)),
            },
          }))
        }}
        onConfirmArtwork={artPlacement => {
          if (artPlacement.id) {
            updatePlanner(prev => ({
              ...prev,
              placements: (prev.placements || []).map(pl => (pl.id === artPlacement.id ? artPlacement : pl)),
            }))
            toast.success('Updated artwork framing')
          } else {
            setPendingPlacement(artPlacement)
            toast('Click any pocket in the binder to place your artwork')
          }
        }}
      />

      {/* Page Management Modal (Insert / Delete / Swap) */}
      {pagesModalOpen && (
        <Modal isOpen title="Manage Binder Pages" onClose={() => setPagesModalOpen(false)} size="sm">
          <div className="space-y-4">
            <div className="space-y-2 rounded-xl border border-border bg-bg-elevated/40 p-3">
              <p className="text-xs font-bold text-text-primary">Sheets ({planner.pages} pages total)</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  onClick={() => {
                    const after = currentSpread.right || currentSpread.left || planner.pages
                    updatePlanner(prev => insertBinderPageSheet(prev, after))
                    toast.success(`Inserted 2 new blank pages after page ${after}`)
                  }}
                >
                  <Plus size={13} /> Insert 2-page sheet here
                </button>
                <button
                  type="button"
                  className="btn-ghost text-xs text-brand-red"
                  disabled={planner.pages <= 2 || (!currentSpread.left && !currentSpread.right)}
                  onClick={() => {
                    const targetPage = currentSpread.left || currentSpread.right || 1
                    if (!window.confirm(`Delete physical sheet containing page ${targetPage}? Placements on those 2 pages will be removed.`)) return
                    updatePlanner(prev => deleteBinderPageSheet(prev, targetPage))
                    setSpreadIndex(prev => Math.max(0, Math.min(prev, totalSpreads(planner.pages - 2) - 1)))
                    toast.success('Deleted 2-page sheet')
                  }}
                >
                  <Trash2 size={13} /> Delete current sheet
                </button>
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-border bg-bg-elevated/40 p-3">
              <p className="text-xs font-bold text-text-primary">Swap two pages</p>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="1"
                  max={planner.pages}
                  className="input h-8 w-20 text-center text-xs"
                  value={swapPageA}
                  onChange={e => setSwapPageA(Number(e.target.value))}
                />
                <span className="text-xs text-text-muted">↔</span>
                <input
                  type="number"
                  min="1"
                  max={planner.pages}
                  className="input h-8 w-20 text-center text-xs"
                  value={swapPageB}
                  onChange={e => setSwapPageB(Number(e.target.value))}
                />
                <button
                  type="button"
                  className="btn-primary text-xs"
                  onClick={() => {
                    const next = swapBinderPages(planner, swapPageA, swapPageB)
                    if (!next) {
                      toast.error('Cannot swap pages that contain a 2-page spread artwork')
                      return
                    }
                    updatePlanner(next)
                    toast.success(`Swapped page ${swapPageA} and page ${swapPageB}`)
                  }}
                >
                  Swap
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Binder Settings Modal */}
      {settingsOpen && (
        <Modal isOpen title="Binder Settings" onClose={() => setSettingsOpen(false)} size="md">
          <div className="space-y-4">
            <label className="block text-xs text-text-secondary">
              Binder title
              <input
                type="text"
                className="input mt-1 w-full text-xs"
                value={planner.name}
                onChange={e => updatePlanner({ name: e.target.value })}
              />
            </label>

            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-text-secondary">Grid size presets</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {PUBLIC_BINDER_SIZES.map(size => (
                  <button
                    key={size.id}
                    type="button"
                    onClick={() => handleResizePreset(size)}
                    className={`rounded-xl border px-2.5 py-2 text-left text-xs transition-colors ${
                      planner.cols === size.cols && planner.rows === size.rows
                        ? 'border-brand-red bg-brand-red/15 font-bold text-text-primary'
                        : 'border-border bg-bg-elevated/40 text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {size.name}
                  </button>
                ))}
              </div>
            </div>

            <label className="block text-xs text-text-secondary">
              Custom page count (even number, 2–200)
              <input
                type="number"
                min="2"
                max="200"
                step="2"
                className="input mt-1 w-32 text-xs tabular-nums"
                defaultValue={planner.pages}
                onBlur={e => handleCustomPages(e.target.value)}
              />
            </label>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-text-secondary">Outer cover color</p>
                <div className="flex flex-wrap gap-1.5">
                  {COLOR_SWATCHES.map(color => (
                    <button
                      key={color}
                      type="button"
                      aria-label={`Outer color ${color}`}
                      onClick={() => updatePlanner({ outer_color: color })}
                      className={`size-6 rounded-full border-2 ${planner.outer_color === color ? 'border-brand-red scale-110' : 'border-white/25'}`}
                      style={{ backgroundColor: color }}
                    />
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-text-secondary">Inside page color</p>
                <div className="flex flex-wrap gap-1.5">
                  {COLOR_SWATCHES.map(color => (
                    <button
                      key={color}
                      type="button"
                      aria-label={`Inside color ${color}`}
                      onClick={() => updatePlanner({ inside_color: color })}
                      className={`size-6 rounded-full border-2 ${planner.inside_color === color ? 'border-brand-red scale-110' : 'border-white/25'}`}
                      style={{ backgroundColor: color }}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-border bg-bg-elevated/40 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-text-secondary">Front cover local artwork</span>
                <button
                  type="button"
                  className="btn-ghost px-2 py-1 text-xs text-brand-red"
                  onClick={() => {
                    setSettingsOpen(false)
                    navigate(`/logo-generator?mode=cover&title=${encodeURIComponent(planner.name || '')}`)
                  }}
                >
                  <Sparkles size={13} aria-hidden="true" /> Create cover logo
                </button>
              </div>
              <select
                aria-label="Front cover local artwork"
                className="select w-full text-xs"
                value={planner.cover_artwork_id || ''}
                onChange={e => updatePlanner({ cover_artwork_id: e.target.value || null })}
              >
                <option value="">None (solid color cover)</option>
                {artworks.map(art => <option key={art.id} value={art.id}>{art.name}</option>)}
              </select>
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                <Checkbox
                  checked={planner.show_cover_title !== false}
                  onChange={e => updatePlanner({ show_cover_title: e.target.checked })}
                />
                <span>Show binder title on cover</span>
              </label>
            </div>

            <div className="flex items-center justify-between border-t border-border pt-3">
              <button
                type="button"
                className="btn-ghost text-xs text-brand-red"
                onClick={async () => {
                  const ok = await confirm({
                    title: 'Reset local binder plan?',
                    message: 'Clear all pages, tray cards, and local artworks stored in this browser? Export .pokevault-binder.json first if you want a backup.',
                    confirmLabel: 'Reset everything',
                    destructive: true,
                  })
                  if (!ok) return
                  setState(createDefaultLocalBinderState())
                  setSpreadIndex(1)
                  setSettingsOpen(false)
                }}
              >
                <RotateCcw size={13} /> Reset local binder
              </button>
              <button type="button" className="btn-primary text-xs" onClick={() => setSettingsOpen(false)}>Done</button>
            </div>
          </div>
        </Modal>
      )}

      {/* Export Artwork PDF Modal */}
      {exportPdfOpen && (
        <Modal isOpen title="Export Placed Artworks as Print-Ready PDF" onClose={() => setExportPdfOpen(false)} size="sm">
          <div className="space-y-3">
            <p className="text-xs text-text-secondary">
              Generates exact 63×88mm Pokémon card tiles at 300 DPI directly in your browser (nothing uploaded to the server).
            </p>
            <label className="block text-xs text-text-secondary">
              Paper size
              <select className="select mt-1 w-full text-xs" value={exportPaper} onChange={e => setExportPaper(e.target.value)}>
                <option value="a4">A4 (210 × 297 mm)</option>
                <option value="letter">US Letter (8.5 × 11 in)</option>
              </select>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
              <Checkbox checked={exportCutLines} onChange={e => setExportCutLines(e.target.checked)} />
              <span>Include corner cut guides</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-ghost text-xs" onClick={() => setExportPdfOpen(false)}>Cancel</button>
              <button type="button" className="btn-primary text-xs" disabled={exportingPdf} onClick={handleExportArtPdf}>
                <Download size={13} /> {exportingPdf ? 'Generating PDF…' : 'Download PDF'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

function BinderAddCardsModal({ onAddCards, onClose }) {
  const [tab, setTab] = useState('search') // 'search' | 'set' | 'decklist'
  const [autoFillOnAdd, setAutoFillOnAdd] = useState(true)

  // Search state
  const [searchQ, setSearchQ] = useState('')
  const debouncedQ = useDebouncedValue(searchQ.trim(), 220)
  const [variantByCard, setVariantByCard] = useState({})

  // Official Set state
  const [setLang, setSetLang] = useState('en')
  const [selectedSetId, setSelectedSetId] = useState('')
  const [onePerNumber, setOnePerNumber] = useState(false)
  const [loadingSet, setLoadingSet] = useState(false)

  // Decklist state
  const [deckText, setDeckText] = useState('')
  const [resolvingDeck, setResolvingDeck] = useState(false)
  const deckFileRef = useRef(null)

  const { data: searchData, isFetching: searching } = useQuery({
    queryKey: ['public-binder-search', debouncedQ],
    queryFn: () => searchProxyCards({ q: debouncedQ, page: 1, page_size: 36 }),
    enabled: tab === 'search' && debouncedQ.length >= 1,
    staleTime: 30_000,
  })

  const { data: languages = ['en'] } = useQuery({
    queryKey: ['official-collection-languages'],
    queryFn: getOfficialCollectionLanguages,
    enabled: tab === 'set',
    staleTime: 60_000,
  })

  const { data: sets = [], isLoading: setsLoading } = useQuery({
    queryKey: ['official-collections', setLang],
    queryFn: () => getOfficialCollections(setLang),
    enabled: tab === 'set',
    staleTime: 60_000,
  })

  const setOptions = useMemo(
    () => (sets || []).map(s => ({ value: s.id, label: `${s.name} (${s.total || s.printed_total || 0} cards)` })),
    [sets],
  )

  const makeTrayCard = ({ card, variantKey = 'normal', variantName = 'Normal', image = null }) => ({
    source_kind: 'public_catalogue',
    source_id: card.set_id || 'catalogue',
    item_key: `pub:${card.id}:${variantKey}`,
    card_id: card.id,
    variant_key: variantKey,
    variant_name: variantName,
    name: card.name || 'Card',
    number: card.number || '',
    set_id: card.set_id || '',
    set_name: card.set_ref?.name || card.set_name || '',
    set_abbreviation: card.set_ref?.abbreviation || null,
    image: image || resolveChecklistImageUrl({ card }) || null,
    is_placeholder: false,
  })

  const handleLoadOfficialSet = async () => {
    if (!selectedSetId) {
      toast.error('Choose an Official Set first')
      return
    }
    setLoadingSet(true)
    try {
      const data = await getOfficialCollection(selectedSetId)
      const entries = data?.entries || []
      const seenNumbers = new Set()
      const mapped = []
      for (const entry of entries) {
        const num = String(entry.card?.number || entry.card_id || '')
        if (onePerNumber && num && seenNumbers.has(num)) continue
        seenNumbers.add(num)
        mapped.push(makeTrayCard({
          card: entry.card || { id: entry.card_id, name: 'Card' },
          variantKey: entry.variant_key || 'normal',
          variantName: entry.variant || 'Normal',
          image: entry.image_url || resolveChecklistImageUrl(entry),
        }))
      }
      if (!mapped.length) {
        toast('No cards found in that set')
        return
      }
      onAddCards(mapped, { autoFill: autoFillOnAdd })
      toast.success(`Added ${mapped.length} cards from set${autoFillOnAdd ? ' and filled binder pockets' : ' to tray'}`)
      onClose()
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Could not load official set'))
    } finally {
      setLoadingSet(false)
    }
  }

  const handleResolveDecklist = async () => {
    if (!deckText.trim()) return
    setResolvingDeck(true)
    try {
      const res = await resolveProxyDecklist(deckText)
      const matched = res?.matched || []
      if (!matched.length) {
        toast.error('No matching cards found')
        return
      }
      const mapped = []
      for (const m of matched) {
        const copies = Math.max(1, Math.min(20, Number(m.copies) || 1))
        for (let i = 0; i < copies; i++) {
          mapped.push(makeTrayCard({
            card: m.card || { id: m.card_id, name: 'Card' },
            variantKey: m.variant_key || 'normal',
            variantName: m.variant || 'Normal',
            image: m.image_url || resolveChecklistImageUrl(m),
          }))
        }
      }
      onAddCards(mapped, { autoFill: autoFillOnAdd })
      toast.success(`Added ${mapped.length} card${mapped.length === 1 ? '' : 's'}${res.unmatched?.length ? ` (${res.unmatched.length} unmatched)` : ''}`)
      onClose()
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Could not resolve decklist'))
    } finally {
      setResolvingDeck(false)
    }
  }

  return (
    <Modal isOpen title="Add Cards to Binder Plan" onClose={onClose} size="lg">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex flex-wrap gap-1.5">
            {[
              ['search', 'Card Search', Search],
              ['set', 'Official Set', Library],
              ['decklist', 'Paste / Upload .txt', ClipboardList],
            ].map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  tab === key ? 'bg-brand-red text-white' : 'border border-border bg-bg-elevated text-text-secondary hover:text-text-primary'
                }`}
              >
                <Icon size={13} aria-hidden="true" /> {label}
              </button>
            ))}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
            <Checkbox checked={autoFillOnAdd} onChange={e => setAutoFillOnAdd(e.target.checked)} />
            <span>Auto-place into open pockets</span>
          </label>
        </div>

        {tab === 'search' && (
          <div className="space-y-3">
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
              <input
                type="search"
                autoFocus
                className="input w-full pl-9 text-xs"
                placeholder="Search by card name or collector number (e.g. Pikachu, 025)…"
                value={searchQ}
                onChange={e => setSearchQ(e.target.value)}
              />
            </div>
            {searching ? (
              <LoadingIndicator compact label="Searching catalogue" />
            ) : !debouncedQ ? (
              <p className="text-xs text-text-muted">Search the public catalogue to add individual cards or all variants into your binder plan.</p>
            ) : !(searchData?.cards?.length) ? (
              <p className="text-xs text-text-muted">No cards matched “{debouncedQ}”.</p>
            ) : (
              <div className="grid max-h-[50vh] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                {searchData.cards.map(card => {
                  const variants = card.variants?.length ? card.variants : [{ key: 'normal', name: 'Normal' }]
                  const chosenKey = variantByCard[card.id] || variants[0].key
                  const chosen = variants.find(v => v.key === chosenKey) || variants[0]
                  return (
                    <div key={card.id} className="flex items-center gap-2.5 rounded-xl border border-border bg-bg-elevated/40 p-2">
                      <img src={chosen.image_url || resolveChecklistImageUrl({ card }) || '/pokeball.svg'} alt={card.name} className="h-14 w-10 shrink-0 rounded object-contain" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="truncate text-xs font-bold text-text-primary">{card.name}</p>
                        <p className="truncate text-[10px] text-text-muted">{card.set_ref?.name || card.set_id} · #{card.number}</p>
                        <div className="flex items-center gap-1.5">
                          {variants.length > 1 ? (
                            <select
                              className="select h-7 min-w-0 flex-1 py-0 text-[11px]"
                              value={chosenKey}
                              onChange={e => setVariantByCard(prev => ({ ...prev, [card.id]: e.target.value }))}
                            >
                              {variants.map(v => <option key={v.key} value={v.key}>{v.name}</option>)}
                            </select>
                          ) : (
                            <span className="flex-1 text-[10px] text-text-muted">{variants[0].name}</span>
                          )}
                          <button
                            type="button"
                            className="btn-primary shrink-0 px-2.5 py-1 text-[11px]"
                            onClick={() => {
                              onAddCards([makeTrayCard({ card, variantKey: chosen.key, variantName: chosen.name, image: chosen.image_url })], { autoFill: autoFillOnAdd })
                              toast.success(`Added ${card.name}`)
                            }}
                          >
                            <Plus size={12} /> Add
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'set' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="text-xs text-text-secondary">
                Language
                <select className="select mt-1 w-full text-xs" value={setLang} onChange={e => { setSetLang(e.target.value); setSelectedSetId('') }}>
                  {languages.map(code => (
                    <option key={code} value={code}>
                      {TCGDEX_LANGUAGES.find(item => item.code === code)?.name || code.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
              <div className="sm:col-span-2">
                <span className="mb-1 block text-xs text-text-secondary">Official Set</span>
                {setsLoading ? (
                  <LoadingIndicator compact label="Loading sets" />
                ) : (
                  <SearchableSelect
                    options={setOptions}
                    value={selectedSetId}
                    onChange={setSelectedSetId}
                    placeholder="Choose an Official Set…"
                    searchPlaceholder="Filter sets…"
                  />
                )}
              </div>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
              <Checkbox checked={onePerNumber} onChange={e => setOnePerNumber(e.target.checked)} />
              <span>One printing per card number (skip Reverse Holo / duplicate variants)</span>
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost text-xs" onClick={onClose}>Cancel</button>
              <button type="button" className="btn-primary text-xs" disabled={!selectedSetId || loadingSet} onClick={handleLoadOfficialSet}>
                {loadingSet ? 'Loading set…' : 'Load set into binder'}
              </button>
            </div>
          </div>
        )}

        {tab === 'decklist' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-text-secondary">Paste a PTCGL / Limitless card list or upload a `.txt` file.</p>
              <div>
                <input
                  ref={deckFileRef}
                  type="file"
                  accept=".txt,text/plain"
                  className="hidden"
                  onChange={async e => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (!f) return
                    setDeckText(await f.text())
                  }}
                />
                <button type="button" className="btn-secondary px-2.5 py-1 text-xs" onClick={() => deckFileRef.current?.click()}>
                  <Upload size={12} /> Upload .txt
                </button>
              </div>
            </div>
            <textarea
              rows={6}
              className="input w-full font-mono text-xs"
              placeholder={'1 Pikachu OBF 025\n1 Raichu PAL 064 [Reverse Holo]'}
              value={deckText}
              onChange={e => setDeckText(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost text-xs" onClick={onClose}>Cancel</button>
              <button type="button" className="btn-primary text-xs" disabled={resolvingDeck || !deckText.trim()} onClick={handleResolveDecklist}>
                {resolvingDeck ? 'Resolving…' : 'Add cards to binder'}
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

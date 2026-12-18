import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  AlertTriangle, ArrowUpDown, Bookmark, Check, ClipboardList, Copy, Download, Eye, EyeOff,
  HelpCircle, Library, Minus, Plus, Printer, RotateCcw, Search, ShoppingCart, Sparkles, Trash2, Upload,
} from 'lucide-react'
import toast from 'react-hot-toast'
import {
  getApiErrorMessage,
  getOfficialCollection,
  getOfficialCollectionLanguages,
  getOfficialCollections,
  logFeatureEvent,
  resolveProxyDecklist,
  resolveSavedView,
  searchProxyCards,
} from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import PublicToolDisabledNotice from '../components/tools/PublicToolDisabledNotice'
import { useShoppingCart } from '../contexts/ShoppingCartContext'
import { useSavedViews } from '../hooks/useSavedViews'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useImagePreview } from '../hooks/useImagePreview'
import { resolveChecklistImageUrl } from '../utils/imageUrl'
import { TCGDEX_LANGUAGES } from '../utils/tcgdexLanguages'
import { MAX_PROXY_CARDS, countMissingProxyArtwork, entryHasProxyArtwork, proxyEmptyLastPageSlots, proxyLayout } from '../utils/proxyCards'
import {
  addProxyItems,
  buildProxySelection,
  COMMON_PTCGL_SET_CODES,
  filterProxyQueue,
  formatProxyDecklist,
  loadProxyDraft,
  loadProxySettings,
  PROXY_SORT_OPTIONS,
  proxyQueueFacets,
  removeProxyItem,
  SAMPLE_PTCGL_DECKLIST,
  saveProxyDraft,
  saveProxySettings,
  setProxyItemCopies,
  setProxyItemsExcluded,
  sortProxyQueue,
  toggleProxyItemExcluded,
} from '../utils/proxyBuilder'
import PokeBallLoader from '../components/PokeBallLoader'
import ProxyPreviewGallery from '../components/checklists/ProxyPreviewGallery'
import ImageZoomOverlay from '../components/ImageZoomOverlay'
import SearchableSelect from '../components/ui/SearchableSelect'
import Checkbox from '../components/ui/Checkbox'
import Modal from '../components/ui/Modal'
import LoadingImage from '../components/ui/LoadingImage'
import LoadingIndicator from '../components/ui/LoadingIndicator'

const SOURCE_TABS = [
  ['set', 'Official Set', Library],
  ['search', 'Card Search', Search],
  ['import', 'Saved View / Cart', Bookmark],
  ['decklist', 'Paste Decklist', ClipboardList],
]

function languageLabel(code) {
  return TCGDEX_LANGUAGES.find(item => item.code === code)?.name || String(code || '').toUpperCase()
}

const HOVER_PREVIEW_WIDTH = 224
const HOVER_PREVIEW_HEIGHT = 336

function ProxyCardThumb({ card, imageUrl, subtitle, onZoom }) {
  const [hoverPos, setHoverPos] = useState(null)
  const imageEntry = { card, image_url: imageUrl || null }
  const smallSrc = resolveChecklistImageUrl(imageEntry, 'small')
  const largeSrc = resolveChecklistImageUrl(imageEntry, 'large') || smallSrc

  useEffect(() => {
    if (!hoverPos) return undefined
    const dismiss = () => setHoverPos(null)
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [hoverPos])

  const openHover = event => {
    if (typeof window === 'undefined') return
    if (window.matchMedia?.('(hover: none)').matches) return
    const rect = event.currentTarget.getBoundingClientRect()
    const margin = 12
    const vw = window.innerWidth
    const vh = window.innerHeight
    let left = rect.right + margin
    if (left + HOVER_PREVIEW_WIDTH > vw - margin) {
      left = Math.max(margin, rect.left - HOVER_PREVIEW_WIDTH - margin)
    }
    const top = Math.max(
      margin,
      Math.min(vh - HOVER_PREVIEW_HEIGHT - margin, rect.top + rect.height / 2 - HOVER_PREVIEW_HEIGHT / 2),
    )
    setHoverPos({ left, top })
  }

  return (
    <>
      <button
        type="button"
        onMouseEnter={openHover}
        onMouseLeave={() => setHoverPos(null)}
        onClick={() => {
          setHoverPos(null)
          onZoom({
            src: largeSrc,
            alt: card.name,
            caption: [card.name, subtitle].filter(Boolean).join(' · '),
          })
        }}
        aria-label={`Inspect ${card.name} artwork`}
        title="Hover to preview, click to enlarge"
        className="group relative h-16 w-12 shrink-0 cursor-zoom-in overflow-hidden rounded bg-bg-card ring-1 ring-transparent transition hover:ring-brand-red/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-red"
      >
        <LoadingImage
          src={smallSrc}
          alt={card.name}
          className="h-full w-full object-contain transition-transform duration-150 group-hover:scale-105"
        />
      </button>

      {hoverPos && typeof document !== 'undefined' && createPortal(
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-50 w-56 rounded-xl border border-border bg-bg-card p-2 shadow-2xl"
          style={{ left: `${hoverPos.left}px`, top: `${hoverPos.top}px` }}
        >
          <img
            src={largeSrc}
            alt=""
            className="aspect-[2.5/3.5] w-full rounded-lg bg-bg-elevated object-contain"
          />
          <p className="mt-1.5 truncate text-center text-[11px] font-bold text-text-primary">{card.name}</p>
          {subtitle && <p className="truncate text-center text-[10px] text-text-muted">{subtitle}</p>}
        </div>,
        document.body,
      )}
    </>
  )
}

export default function ProxyGeneratorPage() {
  const { user } = useAuth()
  const { settings } = useSettings()
  if (!user && settings.public_proxies_enabled === 'false') {
    return <PublicToolDisabledNotice title="Proxy Generator" />
  }
  return <ProxyGeneratorPageInner />
}

function ProxyGeneratorPageInner() {
  const confirm = useConfirmDialog()
  const cart = useShoppingCart()
  const savedViews = useSavedViews()
  const { preview, showPreview, closePreview } = useImagePreview()

  // Persistent user proxy queue (localStorage)
  const [queue, setQueue] = useState(() => loadProxyDraft())
  useEffect(() => {
    saveProxyDraft(queue)
  }, [queue])

  // Source tab & add controls
  const [sourceTab, setSourceTab] = useState('set')
  const { data: languages = ['en'] } = useQuery({
    queryKey: ['checklists', 'collection-languages'],
    queryFn: getOfficialCollectionLanguages,
  })
  const defaultLang = languages.includes('en') ? 'en' : languages[0] || 'en'

  // Tab 1: Official Set
  const [setLang, setSetLang] = useState('en')
  const [selectedSetId, setSelectedSetId] = useState('')
  const [setFilterQ, setSetFilterQ] = useState('')
  const [setFilterRarity, setSetFilterRarity] = useState('')
  const [setFilterVariant, setSetFilterVariant] = useState('')
  const [setOnePerCard, setSetOnePerCard] = useState(false)

  const { data: sets = [], isFetching: setsLoading } = useQuery({
    queryKey: ['proxy-tool-sets', setLang],
    queryFn: () => getOfficialCollections({ lang: setLang, include_checklist: false }),
    enabled: sourceTab === 'set',
  })

  const selectedSetMeta = useMemo(
    () => sets.find(item => item.id === selectedSetId) || null,
    [sets, selectedSetId],
  )

  const { data: loadedSet, isFetching: setCardsLoading, isError: setCardsError } = useQuery({
    queryKey: ['proxy-tool-set-cards', selectedSetId],
    queryFn: () => getOfficialCollection(selectedSetId, { include_hidden: false }),
    enabled: sourceTab === 'set' && Boolean(selectedSetId),
  })

  // Keep ALL official variants (Normal, Normal Holo, Reverse Holo, etc.) so every variant is visible & filterable.
  const setCandidates = useMemo(() => {
    const rawEntries = loadedSet?.entries || []
    const items = []
    for (const entry of rawEntries) {
      if (!entry?.card?.id) continue
      const setSource = loadedSet?.set || selectedSetMeta || entry.card.set_ref
      items.push({
        card_id: entry.card.id,
        variant_id: entry.variant_id ?? null,
        variant_key: entry.variant_key || 'normal',
        variant: entry.variant || 'Normal',
        image_url: entry.image_url || null,
        copies: 1,
        card: {
          ...entry.card,
          set_ref: setSource ? {
            id: setSource.id || entry.card.set_id || '',
            tcg_set_id: setSource.tcg_set_id || entry.card.set_id || '',
            name: setSource.name || entry.card.set_ref?.name || '',
            abbreviation: setSource.abbreviation || selectedSetMeta?.abbreviation || entry.card.set_ref?.abbreviation || null,
            printed_total: setSource.printed_total ?? selectedSetMeta?.printed_total ?? entry.card.set_ref?.printed_total ?? null,
          } : entry.card.set_ref,
        },
      })
    }
    return items
  }, [loadedSet, selectedSetMeta])

  const setFacets = useMemo(() => {
    const rarities = new Set()
    const variants = new Set()
    for (const item of setCandidates) {
      if (item.card?.rarity) rarities.add(item.card.rarity)
      if (item.variant) variants.add(item.variant)
    }
    return {
      rarities: [...rarities].sort((a, b) => a.localeCompare(b)),
      variants: [...variants].sort((a, b) => a.localeCompare(b)),
    }
  }, [setCandidates])

  const filteredSetCandidates = useMemo(() => {
    const term = setFilterQ.trim().toLowerCase()
    const matched = setCandidates.filter(item => {
      if (setFilterRarity && (item.card?.rarity || '') !== setFilterRarity) return false
      if (setFilterVariant && (item.variant || '') !== setFilterVariant) return false
      if (term) {
        const hay = `${item.card?.name || ''} ${item.card?.number || ''} ${item.variant || ''}`.toLowerCase()
        if (!hay.includes(term)) return false
      }
      return true
    })
    if (!setOnePerCard) return matched
    const seenCardIds = new Set()
    return matched.filter(item => {
      if (seenCardIds.has(item.card_id)) return false
      seenCardIds.add(item.card_id)
      return true
    })
  }, [setCandidates, setFilterQ, setFilterRarity, setFilterVariant, setOnePerCard])

  // Tab 2: Card Search
  const [searchLang, setSearchLang] = useState('en')
  const [searchQ, setSearchQ] = useState('')
  const [searchLimit, setSearchLimit] = useState(48)
  const [searchIncludeAllVariants, setSearchIncludeAllVariants] = useState(false)
  const [searchVariantPick, setSearchVariantPick] = useState({})
  const debouncedSearchQ = useDebouncedValue(searchQ.trim(), 250)

  useEffect(() => {
    setSearchLimit(48)
  }, [debouncedSearchQ, searchLang])

  const { data: searchData, isFetching: searchLoading, isError: searchError } = useQuery({
    queryKey: ['proxy-tool-search', searchLang, debouncedSearchQ, searchLimit],
    queryFn: ({ signal }) => searchProxyCards({ q: debouncedSearchQ, lang: searchLang, page: 1, page_size: searchLimit }, { signal }),
    enabled: sourceTab === 'search' && debouncedSearchQ.length >= 1,
    placeholderData: previous => previous,
  })

  const searchCards = searchData?.cards || []
  const searchTotal = searchData?.total || 0

  const buildCandidatesFromCards = (cards, { allVariants = false } = {}) => {
    const out = []
    for (const card of cards) {
      const variants = (card.variants || []).filter(v => !v.is_custom)
      const list = allVariants
        ? (variants.length > 0 ? variants : [{ key: 'normal', name: 'Normal' }])
        : [variants[0] || { key: 'normal', name: 'Normal' }]
      for (const variant of list) {
        out.push({
          card_id: card.id,
          variant_id: variant.variant_id ?? null,
          variant_key: variant.key || 'normal',
          variant: variant.name || 'Normal',
          image_url: variant.image_url || null,
          copies: 1,
          card,
        })
      }
    }
    return out
  }

  const addAllSearchMutation = useMutation({
    mutationFn: async () => {
      let cards = searchCards
      if (searchTotal > cards.length) {
        const res = await searchProxyCards({
          q: debouncedSearchQ,
          lang: searchLang,
          page: 1,
          page_size: Math.min(searchTotal, MAX_PROXY_CARDS),
        })
        cards = res?.cards || []
      }
      return buildCandidatesFromCards(cards, { allVariants: searchIncludeAllVariants })
    },
    onSuccess: candidates => {
      if (!candidates.length) {
        toast.error('No matching cards to add')
        return
      }
      if (candidates.length > MAX_PROXY_CARDS) {
        handleAddCandidates(candidates.slice(0, MAX_PROXY_CARDS))
        toast(`Added first ${MAX_PROXY_CARDS} cards (PDF limit)`)
        return
      }
      handleAddCandidates(candidates)
    },
    onError: error => toast.error(getApiErrorMessage(error, 'Could not load all matching cards')),
  })

  // Tab 3: Saved View / Cart import
  const availableViews = useMemo(
    () => [...(savedViews.views || []), ...(savedViews.publishedViews || [])],
    [savedViews.views, savedViews.publishedViews],
  )
  const [selectedViewId, setSelectedViewId] = useState('')

  const importViewMutation = useMutation({
    mutationFn: async viewId => {
      const view = availableViews.find(v => v.id === viewId)
      if (!view) throw new Error('Choose a saved view first')
      const collected = []
      let page = 1
      let total = 1
      while (collected.length < total && page <= 10) {
        const pageData = await resolveSavedView(view.definition, page, 100)
        total = pageData.total || 0
        const items = pageData.items || []
        if (!items.length) break
        collected.push(...items)
        page += 1
      }
      return { viewName: view.name, items: collected }
    },
    onSuccess: ({ viewName, items }) => {
      if (!items.length) {
        toast('That view currently has no matching cards')
        return
      }
      const mapped = items.map(row => ({
        card_id: row.card_id || row.card?.id,
        variant_id: row.variant_id ?? null,
        variant_key: row.variant_key || 'normal',
        variant: row.variant || 'Normal',
        image_url: row.image_url || null,
        copies: 1,
        card: row.card,
      }))
      const { items: next, added, updated } = addProxyItems(queue, mapped, { incrementExisting: true })
      setQueue(next)
      toast.success(`Imported ${items.length} card${items.length === 1 ? '' : 's'} from "${viewName}" (${added} new${updated ? `, ${updated} updated` : ''})`)
    },
    onError: err => toast.error(getApiErrorMessage(err)),
  })

  const importCart = () => {
    const cartItems = cart?.items || []
    if (!cartItems.length) {
      toast('Your shopping cart is empty')
      return
    }
    const mapped = cartItems
      .filter(item => item.card?.id || item.card_id)
      .map(item => ({
        card_id: item.card?.id || item.card_id,
        variant_id: item.variant_id ?? null,
        variant_key: item.variant_key || 'normal',
        variant: item.variant || item.variant_key || 'Normal',
        image_url: item.image_url || null,
        copies: item.quantity || 1,
        card: item.card || { id: item.card_id, name: item.card_id },
      }))
    const { items: next, added, updated } = addProxyItems(queue, mapped, { incrementExisting: true })
    setQueue(next)
    toast.success(`Imported ${mapped.length} cart item${mapped.length === 1 ? '' : 's'} (${added} new${updated ? `, ${updated} updated` : ''})`)
  }

  // Tab 4: Paste Decklist
  const [decklistLang, setDecklistLang] = useState('en')
  const [decklistText, setDecklistText] = useState('')
  const [showSetCodes, setShowSetCodes] = useState(false)
  const [decklistReport, setDecklistReport] = useState(null)
  const deckFileInputRef = useRef(null)

  const handleUploadDecklistFile = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const content = await file.text()
      if (!content.trim()) {
        toast.error('That text file is empty')
        return
      }
      if (content.length > 20000) {
        toast.error('Decklist file is too large (max 20,000 characters)')
        return
      }
      setDecklistText(content)
      setDecklistReport(null)
      toast.success(`Loaded ${file.name} — click "Resolve & add cards" to import`)
    } catch {
      toast.error('Could not read that text file')
    }
  }

  const resolveDeckMutation = useMutation({
    mutationFn: () => resolveProxyDecklist(decklistText, decklistLang),
    onSuccess: data => {
      setDecklistReport(data)
      if (data.matched?.length) {
        const { items: next, added, updated } = addProxyItems(queue, data.matched, { incrementExisting: true })
        setQueue(next)
        toast.success(`Added ${data.matched.length} unique card${data.matched.length === 1 ? '' : 's'} (${data.total_copies} total copies; ${added} new${updated ? `, ${updated} updated` : ''})`)
      } else {
        toast.error('No cards matched from that decklist. Check the guide below.')
      }
    },
    onError: err => toast.error(getApiErrorMessage(err)),
  })

  // Queue filters, sort order (controls Step 2 & PDF order) + decklist export modal
  const [queueQ, setQueueQ] = useState('')
  const [queueSet, setQueueSet] = useState('')
  const [queueRarity, setQueueRarity] = useState('')
  const [queueVariant, setQueueVariant] = useState('')
  const [queueStatus, setQueueStatus] = useState('all')
  const [queueSort, setQueueSort] = useState('added')
  const [exportOpen, setExportOpen] = useState(false)
  const [exportIncludeVariants, setExportIncludeVariants] = useState(true)
  const [exportIncludeExcluded, setExportIncludeExcluded] = useState(false)
  const [exportCopied, setExportCopied] = useState(false)

  const facets = useMemo(() => proxyQueueFacets(queue), [queue])
  const sortedQueue = useMemo(() => sortProxyQueue(queue, queueSort), [queue, queueSort])
  const filteredQueue = useMemo(
    () => filterProxyQueue(sortedQueue, { q: queueQ, setName: queueSet, rarity: queueRarity, variant: queueVariant, status: queueStatus }),
    [sortedQueue, queueQ, queueSet, queueRarity, queueVariant, queueStatus],
  )
  const includedCount = useMemo(() => queue.filter(item => !item.excluded).length, [queue])
  const excludedCount = queue.length - includedCount
  const selection = useMemo(() => buildProxySelection(sortedQueue), [sortedQueue])
  const missingArtwork = useMemo(() => countMissingProxyArtwork(selection), [selection])

  // Print & PDF settings (persisted in localStorage; reuses exact engine from ProxyGenerator modal)
  const [initialPrintSettings] = useState(() => loadProxySettings())
  const [pdfName, setPdfName] = useState('Custom Proxies')
  const [artwork, setArtwork] = useState(initialPrintSettings.artwork)
  const [fullLayout, setFullLayout] = useState(initialPrintSettings.fullLayout)
  const [showOverlayPill, setShowOverlayPill] = useState(initialPrintSettings.showOverlayPill)
  const [showProxyTag, setShowProxyTag] = useState(initialPrintSettings.showProxyTag)
  const [tone, setTone] = useState(initialPrintSettings.tone)
  const [cutGuides, setCutGuides] = useState(initialPrintSettings.cutGuides)
  const [spacing, setSpacing] = useState(initialPrintSettings.spacing)
  const [includeBacks, setIncludeBacks] = useState(initialPrintSettings.includeBacks)
  const [paper, setPaper] = useState(initialPrintSettings.paper)
  const [size, setSize] = useState(initialPrintSettings.size)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(null)
  const [pdfError, setPdfError] = useState('')
  const [pdfResult, setPdfResult] = useState(null)
  const jobRef = useRef(null)

  useEffect(() => {
    saveProxySettings({
      artwork,
      fullLayout,
      showOverlayPill,
      showProxyTag,
      tone,
      cutGuides,
      spacing,
      includeBacks,
      paper,
      size,
    })
  }, [artwork, fullLayout, showOverlayPill, showProxyTag, tone, cutGuides, spacing, includeBacks, paper, size])

  const layout = useMemo(() => proxyLayout(paper, size, { cutGuides, spacing }), [paper, size, cutGuides, spacing])
  const frontPages = Math.ceil(selection.count / layout.perPage)
  const totalPages = includeBacks ? frontPages * 2 : frontPages
  const emptyLastPageSlots = proxyEmptyLastPageSlots(selection.count, layout.perPage)
  const tooMany = selection.count > MAX_PROXY_CARDS

  useEffect(() => () => jobRef.current?.abort(), [])
  useEffect(() => {
    setPdfResult(null)
    setPdfError('')
  }, [selection, artwork, fullLayout, showOverlayPill, showProxyTag, tone, cutGuides, spacing, includeBacks, layout])

  const handleAddCandidates = (items, { incrementExisting = false } = {}) => {
    if (!items.length) return
    const { items: next, added, updated } = addProxyItems(queue, items, { incrementExisting })
    setQueue(next)
    if (added || updated) {
      toast.success(
        added && updated
          ? `Added ${added} card${added === 1 ? '' : 's'} and updated ${updated}`
          : added
            ? `Added ${added} card${added === 1 ? '' : 's'} to proxy sheet`
            : `Updated ${updated} card${updated === 1 ? '' : 's'} in proxy sheet`,
      )
    } else {
      toast('Selected cards are already in your proxy sheet')
    }
  }

  const handleGenerate = async () => {
    if (!selection.count || tooMany) return
    logFeatureEvent('proxy', 'started', selection.count)
    const controller = new AbortController()
    jobRef.current = controller
    setBusy(true)
    setPdfError('')
    setPdfResult(null)
    setProgress({ completed: 0, name: '' })
    try {
      const { downloadProxyPdf } = await import('../utils/proxyPdf')
      const downloaded = await downloadProxyPdf({
        selection,
        layout,
        artwork,
        fullLayout,
        showOverlayPill,
        showProxyTag,
        tone,
        cutGuides,
        includeBacks,
        name: pdfName.trim() || 'Custom Proxies',
        signal: controller.signal,
        onProgress: setProgress,
      })
      if (!controller.signal.aborted) setPdfResult(downloaded)
      logFeatureEvent('proxy', 'completed', selection.count)
    } catch (cause) {
      logFeatureEvent('proxy', controller.signal.aborted ? 'cancelled' : 'failed')
      if (!controller.signal.aborted) setPdfError(cause.message || 'Could not generate proxies. Please try again.')
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false)
        setProgress(null)
      }
    }
  }

  const queueMap = useMemo(() => new Map(queue.map(item => [item.key, item])), [queue])
  const hasQueueFilters = Boolean(queueQ.trim() || queueSet || queueRarity || queueVariant || queueStatus !== 'all')

  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-16 pt-4">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-2xl font-black tracking-tight text-text-primary">
            <Printer size={22} className="text-blue" aria-hidden="true" /> Proxy Generator
          </h1>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-text-secondary">
            Build printable proxy PDFs from official sets, card search, saved views, your cart, or a pasted decklist. Filter and exclude any cards you do not want before exporting. Your list stays saved in this browser.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-xl border border-border bg-bg-card px-3 py-1.5 text-xs font-semibold tabular-nums text-text-primary">
            {selection.count} {selection.count === 1 ? 'proxy' : 'proxies'} · {totalPages} {totalPages === 1 ? 'page' : 'pages'}
          </span>
          <button
            type="button"
            className="btn-primary text-xs"
            disabled={busy || !selection.count || tooMany}
            onClick={handleGenerate}
          >
            {busy ? <PokeBallLoader size={18} /> : <Download size={15} aria-hidden="true" />}
            {busy ? 'Generating…' : 'Download PDF'}
          </button>
        </div>
      </header>

      {/* Step 1: Add cards */}
      <section aria-label="Add cards to proxy sheet" className="space-y-4 rounded-2xl border border-border bg-bg-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-extrabold text-text-primary">1. Add cards</h2>
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Card source">
            {SOURCE_TABS.map(([id, label, Icon]) => {
              const active = sourceTab === id
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSourceTab(id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-brand-red bg-brand-red/15 text-text-primary'
                      : 'border-border bg-bg-elevated text-text-secondary hover:text-text-primary'
                  }`}
                >
                  <Icon size={13} aria-hidden="true" />
                  {label}
                </button>
              )
            })}
          </div>
        </div>

        {/* Tab 1: Official Set */}
        {sourceTab === 'set' && (
          <div className="space-y-3">
            <div className="grid items-end gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor="proxy-set-lang" className="block text-xs text-text-secondary">
                  Language
                </label>
                <select
                  id="proxy-set-lang"
                  className="select h-10 w-full py-0 text-xs"
                  value={setLang}
                  onChange={event => {
                    setSetLang(event.target.value)
                    setSelectedSetId('')
                    setSetFilterRarity('')
                    setSetFilterVariant('')
                  }}
                >
                  {[...new Set([defaultLang, ...languages])].map(code => (
                    <option key={code} value={code}>{languageLabel(code)}</option>
                  ))}
                </select>
              </div>

              <div className="space-y-1 sm:col-span-2">
                <span className="block text-xs text-text-secondary">Official set</span>
                <SearchableSelect
                  label="Official set"
                  triggerClassName="h-10 py-0 text-xs"
                  value={selectedSetId}
                  onChange={value => {
                    setSelectedSetId(value)
                    setSetFilterQ('')
                    setSetFilterRarity('')
                    setSetFilterVariant('')
                  }}
                  options={[
                    { value: '', label: setsLoading ? 'Loading sets…' : 'Choose a set to load cards…' },
                    ...sets.map(item => ({ value: item.id, label: `${item.name} (${item.total || item.printed_total || '?'} cards)` })),
                  ]}
                />
              </div>
            </div>

            {selectedSetId && (
              setCardsLoading ? (
                <LoadingIndicator compact label="Loading set cards" />
              ) : setCardsError ? (
                <p role="alert" className="text-xs text-brand-red">Could not load cards for this set.</p>
              ) : (
                <div className="space-y-3 rounded-xl border border-border bg-bg-elevated/40 p-3">
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <div className="relative">
                      <Search size={13} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted" />
                      <input
                        type="search"
                        className="input w-full pl-8 text-xs"
                        placeholder="Filter set by name or #number…"
                        aria-label="Filter set cards"
                        value={setFilterQ}
                        onChange={event => setSetFilterQ(event.target.value)}
                      />
                    </div>
                    <select
                      aria-label="Filter set by rarity"
                      className="select text-xs"
                      value={setFilterRarity}
                      onChange={event => setSetFilterRarity(event.target.value)}
                    >
                      <option value="">All rarities</option>
                      {setFacets.rarities.map(r => <option key={r} value={r}>{r}</option>)}
                    </select>
                    <select
                      aria-label="Filter set by variant"
                      className="select text-xs"
                      value={setFilterVariant}
                      onChange={event => setSetFilterVariant(event.target.value)}
                    >
                      <option value="">All variants</option>
                      {setFacets.variants.map(v => <option key={v} value={v}>{v}</option>)}
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                      <Checkbox checked={setOnePerCard} onChange={event => setSetOnePerCard(event.target.checked)} />
                      <span>One printing per card number (skip duplicate Holo / Reverse variants)</span>
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-text-muted tabular-nums">
                        {filteredSetCandidates.length} matching card{filteredSetCandidates.length === 1 ? '' : 's'}
                      </span>
                      <button
                        type="button"
                        className="btn-primary text-xs"
                        disabled={filteredSetCandidates.length === 0}
                        onClick={() => handleAddCandidates(filteredSetCandidates)}
                      >
                        <Plus size={14} aria-hidden="true" /> Add {filteredSetCandidates.length} to proxy sheet
                      </button>
                    </div>
                  </div>
                </div>
              )
            )}
          </div>
        )}

        {/* Tab 2: Card Search */}
        {sourceTab === 'search' && (
          <div className="space-y-3">
            <div className="grid items-end gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor="proxy-search-lang" className="block text-xs text-text-secondary">
                  Language
                </label>
                <select
                  id="proxy-search-lang"
                  aria-label="Search language"
                  className="select h-10 w-full py-0 text-xs"
                  value={searchLang}
                  onChange={event => setSearchLang(event.target.value)}
                >
                  <option value="all">All languages</option>
                  {[...new Set([defaultLang, ...languages])].map(code => (
                    <option key={code} value={code}>{languageLabel(code)}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1 sm:col-span-2">
                <label htmlFor="proxy-search-query" className="block text-xs text-text-secondary">
                  Card name or number
                </label>
                <div className="relative">
                  <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
                  <input
                    id="proxy-search-query"
                    type="search"
                    className="input h-10 w-full py-0 pl-9 text-xs"
                    placeholder="Search public catalogue by card name or number (e.g. Pikachu, 025)…"
                    aria-label="Search cards to add to proxy sheet"
                    value={searchQ}
                    onChange={event => setSearchQ(event.target.value)}
                  />
                </div>
              </div>
            </div>

            {!debouncedSearchQ ? (
              <p className="text-xs text-text-muted">Type a Pokémon, Trainer, or card number above to find cards and add them to your proxy sheet.</p>
            ) : searchLoading && searchCards.length === 0 ? (
              <LoadingIndicator compact label="Searching catalogue" />
            ) : searchError ? (
              <p role="alert" className="text-xs text-brand-red">Could not search the catalogue right now.</p>
            ) : searchCards.length === 0 ? (
              <p className="text-xs text-text-muted">No cards matched “{debouncedSearchQ}”.</p>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-bg-elevated/40 px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                    <span className="text-xs font-semibold text-text-primary tabular-nums">
                      {searchCards.length < searchTotal
                        ? `Showing ${searchCards.length} of ${searchTotal} matching cards`
                        : `${searchTotal} matching card${searchTotal === 1 ? '' : 's'}`}
                    </span>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                      <Checkbox
                        checked={searchIncludeAllVariants}
                        onChange={event => setSearchIncludeAllVariants(event.target.checked)}
                      />
                      <span>Include all variants per card</span>
                    </label>
                  </div>
                  <button
                    type="button"
                    className="btn-primary text-xs"
                    disabled={addAllSearchMutation.isPending || searchTotal === 0}
                    onClick={() => addAllSearchMutation.mutate()}
                  >
                    <Plus size={14} aria-hidden="true" />
                    {addAllSearchMutation.isPending
                      ? 'Adding all…'
                      : `Add all ${searchTotal}${searchIncludeAllVariants ? ' (all variants)' : ''} to proxy sheet`}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {searchCards.map(card => {
                    const variants = (card.variants || []).filter(v => !v.is_custom)
                    const chosenKey = searchVariantPick[card.id] || variants[0]?.key || 'normal'
                    const chosenVariant = variants.find(v => v.key === chosenKey) || { key: 'normal', name: 'Normal' }
                    const existing = queueMap.get(`${card.id}::${chosenVariant.key}`)
                    const addedVariantCount = variants.filter(v => queueMap.has(`${card.id}::${v.key}`)).length
                    const cardSubtitle = [card.set_ref?.name || card.set_id, card.number ? `#${card.number}` : null, card.lang?.toUpperCase()].filter(Boolean).join(' · ')
                    return (
                      <article key={card.id} className="flex min-w-0 items-center gap-2.5 rounded-xl border border-border bg-bg-elevated/40 p-2.5">
                        <ProxyCardThumb card={card} imageUrl={chosenVariant.image_url} subtitle={cardSubtitle} onZoom={showPreview} />
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="truncate text-xs font-bold text-text-primary" title={card.name}>{card.name}</p>
                          <p className="truncate text-[11px] text-text-muted">
                            {cardSubtitle}
                          </p>
                          <div className="flex items-center justify-between gap-1.5">
                            {variants.length > 1 ? (
                              <select
                                aria-label={`Variant for ${card.name}`}
                                className="select min-w-0 flex-1 py-1 text-[11px]"
                                value={chosenVariant.key}
                                onChange={event => setSearchVariantPick(prev => ({ ...prev, [card.id]: event.target.value }))}
                              >
                                {variants.map(v => <option key={v.key} value={v.key}>{v.name}</option>)}
                              </select>
                            ) : (
                              <span className="min-w-0 truncate rounded-lg border border-border bg-bg-card px-2 py-1 text-[11px] text-text-secondary">
                                {chosenVariant.name}
                              </span>
                            )}
                            <button
                              type="button"
                              className="btn-primary ml-auto shrink-0 px-2.5 py-1 text-[11px]"
                              onClick={() => handleAddCandidates([{
                                card_id: card.id,
                                variant_id: chosenVariant.variant_id ?? null,
                                variant_key: chosenVariant.key,
                                variant: chosenVariant.name,
                                image_url: chosenVariant.image_url || null,
                                copies: 1,
                                card,
                              }], { incrementExisting: true })}
                            >
                              <Plus size={12} aria-hidden="true" /> {existing ? `Add (${existing.copies}×)` : 'Add'}
                            </button>
                          </div>
                          {variants.length > 1 && (
                            <div className="flex justify-end">
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 rounded-md border border-border bg-bg-card px-2 py-0.5 text-[10px] font-semibold text-text-secondary transition-colors hover:border-brand-red/60 hover:text-text-primary"
                                onClick={() => handleAddCandidates(
                                  variants.map(v => ({
                                    card_id: card.id,
                                    variant_id: v.variant_id ?? null,
                                    variant_key: v.key,
                                    variant: v.name,
                                    image_url: v.image_url || null,
                                    copies: 1,
                                    card,
                                  })),
                                )}
                              >
                                <Plus size={10} aria-hidden="true" />
                                {addedVariantCount === variants.length
                                  ? `All ${variants.length} variants added`
                                  : `Add all ${variants.length} variants`}
                              </button>
                            </div>
                          )}
                        </div>
                      </article>
                    )
                  })}
                </div>

                {searchCards.length < searchTotal && (
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      className="btn-ghost text-xs"
                      disabled={searchLoading}
                      onClick={() => setSearchLimit(prev => prev + 48)}
                    >
                      {searchLoading ? 'Loading more…' : `Load more (${searchTotal - searchCards.length} remaining)`}
                    </button>
                    {searchTotal <= 400 && (
                      <button
                        type="button"
                        className="btn-ghost text-xs text-text-secondary"
                        disabled={searchLoading}
                        onClick={() => setSearchLimit(searchTotal)}
                      >
                        Show all ({searchTotal})
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Saved View / Cart */}
        {sourceTab === 'import' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2.5 rounded-xl border border-border bg-bg-elevated/40 p-3.5">
              <p className="flex items-center gap-1.5 text-xs font-bold text-text-primary">
                <Bookmark size={14} className="text-yellow" aria-hidden="true" /> Import from Saved View
              </p>
              <p className="text-[11px] text-text-muted">
                Pull matching cards from any of your saved views or published views into your proxy sheet.
              </p>
              <div className="flex flex-wrap gap-2">
                <select
                  aria-label="Choose saved view to import"
                  className="select min-w-[11rem] flex-1 text-xs"
                  value={selectedViewId}
                  onChange={event => setSelectedViewId(event.target.value)}
                >
                  <option value="">{availableViews.length ? 'Choose a saved view…' : 'No saved views available'}</option>
                  {availableViews.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select>
                <button
                  type="button"
                  className="btn-primary text-xs"
                  disabled={!selectedViewId || importViewMutation.isPending}
                  onClick={() => importViewMutation.mutate(selectedViewId)}
                >
                  {importViewMutation.isPending ? 'Loading…' : 'Import cards'}
                </button>
              </div>
            </div>

            <div className="space-y-2.5 rounded-xl border border-border bg-bg-elevated/40 p-3.5">
              <p className="flex items-center gap-1.5 text-xs font-bold text-text-primary">
                <ShoppingCart size={14} className="text-green" aria-hidden="true" /> Import from Shopping Cart
              </p>
              <p className="text-[11px] text-text-muted">
                Load every card currently in your shopping cart, preserving each card's copy quantity.
              </p>
              <button
                type="button"
                className="btn-primary text-xs"
                disabled={!cart?.items?.length}
                onClick={importCart}
              >
                <Plus size={14} aria-hidden="true" /> Import cart ({cart?.items?.length || 0} {cart?.items?.length === 1 ? 'item' : 'items'})
              </button>
            </div>
          </div>
        )}

        {/* Tab 4: Paste Decklist with clear step-by-step guidance */}
        {sourceTab === 'decklist' && (
          <div className="space-y-3">
            <div className="space-y-2 rounded-xl border border-blue/30 bg-blue/5 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 font-bold text-text-primary">
                  <HelpCircle size={14} className="text-blue" aria-hidden="true" /> How to format or paste a decklist
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="text-[11px] font-semibold text-blue hover:underline"
                    onClick={() => setShowSetCodes(prev => !prev)}
                  >
                    {showSetCodes ? 'Hide set codes' : 'Show common set codes'}
                  </button>
                  <input
                    ref={deckFileInputRef}
                    type="file"
                    accept=".txt,text/plain"
                    className="hidden"
                    aria-label="Upload decklist .txt file"
                    onChange={handleUploadDecklistFile}
                  />
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-bg-card px-2 py-0.5 text-[11px] font-semibold text-text-primary hover:border-blue"
                    onClick={() => deckFileInputRef.current?.click()}
                  >
                    <Upload size={11} className="text-blue" aria-hidden="true" /> Upload .txt
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-bg-card px-2 py-0.5 text-[11px] font-semibold text-text-primary hover:border-blue"
                    onClick={() => { setDecklistText(SAMPLE_PTCGL_DECKLIST); setDecklistReport(null) }}
                  >
                    <Sparkles size={11} className="text-yellow" aria-hidden="true" /> Load sample decklist
                  </button>
                </div>
              </div>
              <ul className="list-disc space-y-1 pl-4 text-[11px] text-text-secondary">
                <li>
                  <strong>Standard line format:</strong> <code className="rounded bg-bg-elevated px-1 py-0.5 text-text-primary">Quantity Card Name SET Number</code> — e.g. <code className="rounded bg-bg-elevated px-1 py-0.5 text-text-primary">4 Charmander OBF 026</code>, <code className="rounded bg-bg-elevated px-1 py-0.5 text-text-primary">2x Ultra Ball SVI 196</code>, or with a variant tag like <code className="rounded bg-bg-elevated px-1 py-0.5 text-text-primary">2 Charmander OBF 026 [Reverse Holo]</code>.
                </li>
                <li>
                  <strong>Direct paste supported:</strong> In <em>Pokémon TCG Live</em> click <strong>Export</strong> on your deck, or on <em>Limitless TCG</em> click <strong>Copy to Clipboard (PTCGL)</strong>, then paste straight below.
                </li>
                <li>
                  <strong>Automatic cleanup:</strong> Section headers (<code className="rounded bg-bg-elevated px-1">Pokémon: 14</code>, <code className="rounded bg-bg-elevated px-1">Trainer: 34</code>, <code className="rounded bg-bg-elevated px-1">Energy: 12</code>), blank lines, and <code className="rounded bg-bg-elevated px-1">{'{R}'}</code> energy symbols are handled automatically.
                </li>
              </ul>

              {showSetCodes && (
                <div className="grid grid-cols-2 gap-1.5 border-t border-border pt-2 sm:grid-cols-4">
                  {COMMON_PTCGL_SET_CODES.map(([code, setName]) => (
                    <span key={code} className="truncate rounded border border-border bg-bg-card px-2 py-1 text-[10px] text-text-secondary">
                      <strong className="text-text-primary">{code}</strong> · {setName}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs text-text-secondary">
                <span className="shrink-0">Catalogue language:</span>
                <select
                  className="select w-auto min-w-[9rem] py-1 text-xs"
                  value={decklistLang}
                  onChange={event => setDecklistLang(event.target.value)}
                >
                  {[...new Set([defaultLang, ...languages])].map(code => (
                    <option key={code} value={code}>{languageLabel(code)}</option>
                  ))}
                </select>
              </label>
              {decklistText && (
                <button type="button" className="text-xs text-text-muted hover:text-text-primary" onClick={() => { setDecklistText(''); setDecklistReport(null) }}>
                  Clear text
                </button>
              )}
            </div>

            <textarea
              rows={7}
              maxLength={20000}
              aria-label="Paste Pokémon TCG Live or Limitless decklist"
              className="input w-full resize-y font-mono text-xs leading-relaxed"
              placeholder={'Pokémon: 6\n4 Charmander OBF 026\n2 Charizard ex OBF 125\n\nTrainer: 4\n4 Ultra Ball SVI 196'}
              value={decklistText}
              onChange={event => setDecklistText(event.target.value)}
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-text-muted">
                Matched cards are added to your proxy sheet below with their deck quantities.
              </span>
              <button
                type="button"
                className="btn-primary text-xs"
                disabled={!decklistText.trim() || resolveDeckMutation.isPending}
                onClick={() => resolveDeckMutation.mutate()}
              >
                {resolveDeckMutation.isPending ? 'Resolving decklist…' : 'Resolve & add cards'}
              </button>
            </div>

            {decklistReport && (
              <div className="space-y-2 rounded-xl border border-border bg-bg-elevated/40 p-3 text-xs">
                <p className="font-semibold text-text-primary">
                  Resolved {decklistReport.matched.length} unique card{decklistReport.matched.length === 1 ? '' : 's'} ({decklistReport.total_copies} total copies)
                  {decklistReport.unmatched.length > 0 ? ` · ${decklistReport.unmatched.length} unmatched` : ' · all lines matched!'}
                </p>
                {decklistReport.unmatched.length > 0 && (
                  <ul className="space-y-1.5 border-t border-border pt-2">
                    {decklistReport.unmatched.map(item => (
                      <li key={`${item.line}-${item.raw}`} className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="min-w-0 flex-1 text-yellow">
                          Line {item.line}: <code className="rounded bg-bg-card px-1 text-text-primary">{item.raw}</code> — {item.reason}
                        </span>
                        {item.name && (
                          <button
                            type="button"
                            className="shrink-0 font-semibold text-blue hover:underline"
                            onClick={() => {
                              setSearchLang(decklistLang)
                              setSearchQ(item.name)
                              setSourceTab('search')
                            }}
                          >
                            Search “{item.name}”
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Step 2: Filter, exclude, and set copies */}
      <section aria-label="Selected proxy cards" className="space-y-4 rounded-2xl border border-border bg-bg-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-extrabold text-text-primary">
              2. Filter, exclude &amp; adjust copies
            </h2>
            <p className="mt-0.5 text-[11px] text-text-muted">
              {includedCount} included ({selection.count} total {selection.count === 1 ? 'copy' : 'copies'})
              {excludedCount > 0 ? ` · ${excludedCount} excluded from PDF` : ''}
            </p>
          </div>

          {queue.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className="btn-secondary px-2.5 py-1 text-xs"
                onClick={() => {
                  setExportCopied(false)
                  setExportOpen(true)
                }}
              >
                <ClipboardList size={13} aria-hidden="true" /> Export decklist
              </button>
              <button
                type="button"
                className="btn-ghost px-2.5 py-1 text-xs"
                disabled={filteredQueue.every(item => item.excluded)}
                onClick={() => setQueue(prev => setProxyItemsExcluded(prev, filteredQueue.map(i => i.key), true))}
              >
                <EyeOff size={13} aria-hidden="true" /> Exclude shown ({filteredQueue.length})
              </button>
              <button
                type="button"
                className="btn-ghost px-2.5 py-1 text-xs"
                disabled={filteredQueue.every(item => !item.excluded)}
                onClick={() => setQueue(prev => setProxyItemsExcluded(prev, filteredQueue.map(i => i.key), false))}
              >
                <Eye size={13} aria-hidden="true" /> Include shown
              </button>
              {excludedCount > 0 && (
                <button
                  type="button"
                  className="btn-ghost px-2.5 py-1 text-xs"
                  onClick={() => setQueue(prev => prev.map(item => ({ ...item, excluded: false })))}
                >
                  Include all
                </button>
              )}
              <button
                type="button"
                className="btn-ghost px-2.5 py-1 text-xs"
                onClick={() => setQueue(prev => prev.map(item => ({ ...item, copies: 1 })))}
              >
                Reset to 1×
              </button>
              <button
                type="button"
                className="btn-ghost px-2.5 py-1 text-xs text-brand-red"
                onClick={async () => {
                  const ok = await confirm({
                    title: 'Clear proxy sheet?',
                    message: `Remove all ${queue.length} cards from your current proxy list?`,
                    confirmLabel: 'Clear list',
                    destructive: true,
                  })
                  if (ok) {
                    setQueue([])
                    setQueueQ('')
                    setQueueSet('')
                    setQueueRarity('')
                    setQueueVariant('')
                    setQueueStatus('all')
                  }
                }}
              >
                <Trash2 size={13} aria-hidden="true" /> Clear all
              </button>
            </div>
          )}
        </div>

        {queue.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-bg-elevated/30 p-8 text-center text-xs text-text-muted">
            Your proxy sheet is empty. Add cards from an Official Set, Card Search, Saved View / Cart, or Paste Decklist above.
          </div>
        ) : (
          <>
            <div className="space-y-2.5 rounded-xl border border-border bg-bg-elevated/40 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by inclusion status">
                  {[
                    ['all', `All (${queue.length})`],
                    ['included', `Included (${includedCount})`],
                    ['excluded', `Excluded (${excludedCount})`],
                  ].map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={queueStatus === val}
                      onClick={() => setQueueStatus(val)}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                        queueStatus === val
                          ? 'border-brand-red bg-brand-red/15 text-text-primary'
                          : 'border-border bg-bg-card text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                <div className="relative min-w-[12rem] flex-1">
                  <Search size={13} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted" />
                  <input
                    type="search"
                    className="input w-full pl-8 text-xs"
                    placeholder="Filter proxy list by name, set, or number…"
                    aria-label="Filter proxy sheet"
                    value={queueQ}
                    onChange={event => setQueueQ(event.target.value)}
                  />
                </div>

                <label className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
                  <ArrowUpDown size={13} aria-hidden="true" className="shrink-0 text-text-muted" />
                  <span className="sr-only">Sort proxy sheet and print order</span>
                  <select
                    aria-label="Sort proxy sheet and print order"
                    className="select w-auto min-w-[10.5rem] py-1.5 text-xs"
                    value={queueSort}
                    onChange={event => setQueueSort(event.target.value)}
                  >
                    {PROXY_SORT_OPTIONS.map(([val, lbl]) => (
                      <option key={val} value={val}>Sort: {lbl}</option>
                    ))}
                  </select>
                </label>

                {hasQueueFilters && (
                  <button
                    type="button"
                    className="btn-ghost px-2 py-1 text-xs"
                    onClick={() => { setQueueQ(''); setQueueSet(''); setQueueRarity(''); setQueueVariant(''); setQueueStatus('all') }}
                  >
                    <RotateCcw size={12} aria-hidden="true" /> Reset filters
                  </button>
                )}
              </div>

              {(facets.sets.length > 1 || facets.rarities.length > 1 || facets.variants.length > 1) && (
                <div className="grid gap-2 sm:grid-cols-3">
                  <select aria-label="Filter proxy sheet by set" className="select text-xs" value={queueSet} onChange={event => setQueueSet(event.target.value)}>
                    <option value="">All sets ({facets.sets.length})</option>
                    {facets.sets.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                  <select aria-label="Filter proxy sheet by rarity" className="select text-xs" value={queueRarity} onChange={event => setQueueRarity(event.target.value)}>
                    <option value="">All rarities ({facets.rarities.length})</option>
                    {facets.rarities.map(r => <option key={r} value={r}>{r}</option>)}
                  </select>
                  <select aria-label="Filter proxy sheet by variant" className="select text-xs" value={queueVariant} onChange={event => setQueueVariant(event.target.value)}>
                    <option value="">All variants ({facets.variants.length})</option>
                    {facets.variants.map(v => <option key={v} value={v}>{v}</option>)}
                  </select>
                </div>
              )}
            </div>

            {filteredQueue.length === 0 ? (
              <p className="py-6 text-center text-xs text-text-muted">No cards in your proxy list match the current filters.</p>
            ) : (
              <div className="grid max-h-[30rem] grid-cols-1 gap-2.5 overflow-y-auto pr-0.5 sm:grid-cols-2 lg:grid-cols-3">
                {filteredQueue.map(item => {
                  const itemSubtitle = [item.card.set_ref?.name || item.card.set_id, item.card.number ? `#${item.card.number}` : null, item.variant].filter(Boolean).join(' · ')
                  return (
                  <article
                    key={item.key}
                    className={`flex min-w-0 items-center gap-2.5 rounded-xl border p-2.5 transition-opacity ${
                      item.excluded
                        ? 'border-dashed border-border bg-bg-elevated/25 opacity-60'
                        : 'border-border bg-bg-elevated/50'
                    }`}
                  >
                    <ProxyCardThumb card={item.card} imageUrl={item.image_url} subtitle={itemSubtitle} onZoom={showPreview} />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-start justify-between gap-1.5">
                        <p className="truncate text-xs font-bold text-text-primary" title={item.card.name}>
                          {item.card.name}
                        </p>
                        <div className="flex shrink-0 items-center gap-1">
                          {!entryHasProxyArtwork(item) && (
                            <span
                              title="No artwork scan available — will print using the minimal text template"
                              className="inline-flex items-center gap-0.5 rounded border border-yellow/40 bg-yellow/10 px-1.5 py-0.5 text-[10px] font-semibold text-yellow"
                            >
                              <AlertTriangle size={10} aria-hidden="true" /> No scan
                            </span>
                          )}
                          {item.excluded && (
                            <span className="rounded border border-border bg-bg-card px-1.5 py-0.5 text-[10px] font-semibold text-text-muted">
                              Excluded
                            </span>
                          )}
                        </div>
                      </div>
                      <p className="truncate text-[11px] text-text-muted">
                        {itemSubtitle}
                      </p>
                      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                        <div className="inline-flex items-center rounded-lg border border-border bg-bg-card">
                          <button
                            type="button"
                            aria-label={`Decrease copies for ${item.card.name}`}
                            disabled={item.excluded || item.copies <= 1}
                            onClick={() => setQueue(prev => setProxyItemCopies(prev, item.key, item.copies - 1))}
                            className="p-1 text-text-secondary hover:text-text-primary disabled:opacity-35"
                          >
                            <Minus size={12} aria-hidden="true" />
                          </button>
                          <span className="min-w-[2rem] text-center text-xs font-bold tabular-nums text-text-primary">
                            {item.copies}×
                          </span>
                          <button
                            type="button"
                            aria-label={`Increase copies for ${item.card.name}`}
                            disabled={item.excluded || item.copies >= 99}
                            onClick={() => setQueue(prev => setProxyItemCopies(prev, item.key, item.copies + 1))}
                            className="p-1 text-text-secondary hover:text-text-primary disabled:opacity-35"
                          >
                            <Plus size={12} aria-hidden="true" />
                          </button>
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-pressed={!item.excluded}
                            onClick={() => setQueue(prev => toggleProxyItemExcluded(prev, item.key))}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold transition-colors ${
                              item.excluded
                                ? 'border-border bg-bg-card text-text-secondary hover:text-green'
                                : 'border-green/40 bg-green/10 text-green hover:border-yellow/50 hover:text-yellow'
                            }`}
                          >
                            {item.excluded ? <><Eye size={11} aria-hidden="true" /> Include</> : <><Check size={11} aria-hidden="true" /> Included</>}
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove ${item.card.name} from proxy sheet`}
                            title="Remove from list"
                            onClick={() => setQueue(prev => removeProxyItem(prev, item.key))}
                            className="btn-ghost p-1 text-text-muted hover:text-brand-red"
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                  )
                })}
              </div>
            )}
          </>
        )}
      </section>

      {/* Step 3: Print settings, preview & PDF download */}
      <section aria-label="Proxy print settings and preview" className="space-y-4 rounded-2xl border border-border bg-bg-card p-4 sm:p-5">
        <h2 className="text-sm font-extrabold text-text-primary">3. Print layout, preview &amp; download</h2>

        <div className="grid gap-5 lg:grid-cols-2">
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <label className="block text-xs font-semibold text-text-secondary">
              PDF title / filename
              <input
                type="text"
                maxLength={80}
                className="input mt-1 w-full text-xs"
                value={pdfName}
                onChange={event => setPdfName(event.target.value)}
                placeholder="Custom Proxies"
              />
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="block text-xs font-semibold text-text-secondary">
                Image style
                <select className="select mt-1 w-full text-xs" value={artwork} onChange={event => setArtwork(event.target.value)}>
                  <option value="full">Full card image</option>
                  <option value="minimal">Minimal placeholder</option>
                </select>
              </label>

              {artwork === 'full' && (
                <label className="block text-xs font-semibold text-text-secondary">
                  Full-art layout
                  <select className="select mt-1 w-full text-xs" value={fullLayout} onChange={event => setFullLayout(event.target.value)}>
                    <option value="edge">Edge-to-edge (clean)</option>
                    <option value="footer">Classic (white footer)</option>
                  </select>
                </label>
              )}
            </div>

            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {artwork === 'full' && fullLayout === 'edge' && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                  <Checkbox checked={showOverlayPill} onChange={event => setShowOverlayPill(event.target.checked)} />
                  <span>Show overlay badge</span>
                </label>
              )}
              <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                <Checkbox checked={showProxyTag} onChange={event => setShowProxyTag(event.target.checked)} />
                <span>Show PROXY label</span>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="block text-xs font-semibold text-text-secondary">
                Appearance / Ink saver
                <select className="select mt-1 w-full text-xs" value={tone} onChange={event => setTone(event.target.value)}>
                  <option value="normal">Full color</option>
                  <option value="faded">Faded (60%)</option>
                  <option value="grayscale">Grayscale (ink saver)</option>
                  <option value="grayscale_faded">Grayscale &amp; faded</option>
                </select>
              </label>
              <label className="block text-xs font-semibold text-text-secondary">
                Cut guides
                <select className="select mt-1 w-full text-xs" value={cutGuides} onChange={event => setCutGuides(event.target.value)}>
                  <option value="dashed">Dashed border</option>
                  <option value="crop">Corner crop marks</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap gap-x-4 gap-y-2">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                <Checkbox checked={spacing} onChange={event => setSpacing(event.target.checked)} />
                <span>Add spacing between cards</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                <Checkbox checked={includeBacks} onChange={event => setIncludeBacks(event.target.checked)} />
                <span>Include double-sided card backs</span>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="block text-xs font-semibold text-text-secondary">
                Paper
                <select className="select mt-1 w-full text-xs" value={paper} onChange={event => setPaper(event.target.value)}>
                  <option value="a4">A4</option>
                  <option value="letter">US Letter</option>
                </select>
              </label>
              <label className="block text-xs font-semibold text-text-secondary">
                Card size
                <select className="select mt-1 w-full text-xs" value={size} onChange={event => setSize(event.target.value)}>
                  <option value="template">65 × 90 mm</option>
                  <option value="standard">63 × 88 mm</option>
                </select>
              </label>
            </div>
          </fieldset>

          <div className="min-w-0">
            {selection.count === 0 ? (
              <div className="grid h-full min-h-48 place-items-center rounded-xl border border-dashed border-border bg-bg-elevated/30 p-6 text-center text-xs text-text-muted">
                Add or include at least one card to preview your printable proxy layout.
              </div>
            ) : tooMany ? (
              <p role="alert" className="rounded-xl border border-brand-red/40 bg-brand-red/10 p-4 text-xs text-brand-red-light">
                A PDF can contain up to {MAX_PROXY_CARDS} proxies. Exclude some cards or reduce copy counts to continue.
              </p>
            ) : (
              <ProxyPreviewGallery
                selection={selection}
                layout={layout}
                artwork={artwork}
                fullLayout={fullLayout}
                showOverlayPill={showOverlayPill}
                showProxyTag={showProxyTag}
                tone={tone}
                cutGuides={cutGuides}
                onEnlarge={showPreview}
              />
            )}
          </div>
        </div>

        <div className="space-y-2 rounded-xl border border-border bg-bg-elevated/40 p-3 text-xs text-text-secondary">
          <p role="status" className="font-semibold text-text-primary">
            {selection.count} {selection.count === 1 ? 'proxy' : 'proxies'} · {totalPages} {totalPages === 1 ? 'page' : 'pages'}
            {includeBacks && frontPages > 0 ? ` (${frontPages} front + ${frontPages} back)` : ''} · {layout.perPage} per page
            {emptyLastPageSlots > 0 && (
              <span className="font-normal text-text-secondary">
                {' '}· {emptyLastPageSlots} empty {emptyLastPageSlots === 1 ? 'slot' : 'slots'} on last page
              </span>
            )}
          </p>
          {artwork === 'full' && missingArtwork.entries > 0 && (
            <p role="status" className="flex items-start gap-1.5 text-yellow">
              <AlertTriangle size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>
                {missingArtwork.entries} included {missingArtwork.entries === 1 ? 'card has' : 'cards have'} no artwork scan ({missingArtwork.copies} {missingArtwork.copies === 1 ? 'copy' : 'copies'}) and will print using the minimal text template.
              </span>
            </p>
          )}
          <p>
            Print the PDF at 100% / actual size with page scaling disabled. {cutGuides === 'crop' ? 'Cut along the corner crop marks.' : 'Cut along the dashed borders.'}
            {includeBacks ? ' Flip on the long edge for double-sided printing.' : ''} Generating proxies never modifies collection ownership.
          </p>
        </div>

        {busy && (
          <div className="space-y-1">
            <progress aria-label="Proxy generation progress" className="w-full accent-brand-red" max={selection.count} value={progress?.completed || 0} />
            <p role="status" className="break-words text-xs text-text-secondary">
              Preparing {progress?.completed || 0}/{selection.count}{progress?.name ? ` · ${progress.name}` : ''}
            </p>
          </div>
        )}

        {pdfError && <p role="alert" className="text-sm text-brand-red">{pdfError}</p>}
        {pdfResult && (
          <div role="status" className="space-y-1 text-sm text-green">
            <p>Downloaded {pdfResult.count} {pdfResult.count === 1 ? 'proxy' : 'proxies'}.</p>
            {pdfResult.fallbacks > 0 && (
              <p className="text-yellow">
                {pdfResult.fallbacks} {pdfResult.fallbacks === 1 ? 'proxy used' : 'proxies used'} the minimal template because the card image was unavailable.
              </p>
            )}
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          {busy && (
            <button type="button" className="btn-ghost text-xs" onClick={() => jobRef.current?.abort()}>
              Cancel
            </button>
          )}
          <button
            type="button"
            className="btn-primary text-xs"
            disabled={busy || !selection.count || tooMany}
            onClick={handleGenerate}
          >
            {busy ? <PokeBallLoader size={18} /> : <Download size={15} aria-hidden="true" />}
            {busy ? 'Generating…' : 'Download PDF'}
          </button>
        </div>
      </section>

      {preview && <ImageZoomOverlay src={preview.src} alt={preview.alt} caption={preview.caption} onClose={closePreview} />}

      <Modal
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
        title="Export proxy decklist"
        size="lg"
      >
        {(() => {
          const exportedText = formatProxyDecklist(sortedQueue, {
            title: pdfName,
            includeVariants: exportIncludeVariants,
            includeExcluded: exportIncludeExcluded,
          })
          const handleCopy = async () => {
            try {
              await navigator.clipboard.writeText(exportedText)
              setExportCopied(true)
              toast.success('Decklist copied to clipboard')
              setTimeout(() => setExportCopied(false), 2000)
            } catch {
              toast.error('Could not copy automatically — select the text and copy manually')
            }
          }
          const handleDownloadTxt = () => {
            const slug = (pdfName || 'proxy-decklist')
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-|-$/g, '') || 'proxy-decklist'
            const blob = new Blob([exportedText + '\n'], { type: 'text/plain;charset=utf-8' })
            const url = URL.createObjectURL(blob)
            const a = document.createElement('a')
            a.href = url
            a.download = `${slug}.txt`
            document.body.appendChild(a)
            a.click()
            a.remove()
            URL.revokeObjectURL(url)
            toast.success(`Downloaded ${slug}.txt`)
          }
          return (
            <div className="space-y-4">
              <p className="text-xs text-text-secondary">
                Save or share your proxy card list as text. You can paste it back into the <strong>Paste Decklist</strong> tab anytime to reload your proxies.
              </p>

              <div className="space-y-2 rounded-xl border border-border bg-bg-elevated/40 p-3">
                <label className="flex cursor-pointer items-start gap-2 text-xs text-text-secondary">
                  <Checkbox
                    checked={exportIncludeVariants}
                    onChange={event => {
                      setExportIncludeVariants(event.target.checked)
                      setExportCopied(false)
                    }}
                  />
                  <span>
                    <strong className="text-text-primary">Include variant tags</strong> (e.g. <code className="rounded bg-bg-card px-1 text-[11px]">[Reverse Holo]</code>) — restores exact card finishes when re-pasted here; uncheck for pure PTCGL / Limitless format.
                  </span>
                </label>

                {excludedCount > 0 && (
                  <label className="flex cursor-pointer items-start gap-2 text-xs text-text-secondary">
                    <Checkbox
                      checked={exportIncludeExcluded}
                      onChange={event => {
                        setExportIncludeExcluded(event.target.checked)
                        setExportCopied(false)
                      }}
                    />
                    <span>
                      Include {excludedCount} excluded {excludedCount === 1 ? 'card' : 'cards'} as <code className="rounded bg-bg-card px-1 text-[11px]">#</code> comments (skipped automatically when re-pasted)
                    </span>
                  </label>
                )}
              </div>

              <textarea
                readOnly
                rows={10}
                aria-label="Exported proxy decklist"
                className="input w-full resize-y font-mono text-xs leading-relaxed"
                value={exportedText}
                onFocus={event => event.target.select()}
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-text-muted tabular-nums">
                  {includedCount} included {includedCount === 1 ? 'card' : 'cards'} ({selection.count} total {selection.count === 1 ? 'copy' : 'copies'})
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn-secondary text-xs"
                    disabled={includedCount === 0 && !exportIncludeExcluded}
                    onClick={handleCopy}
                  >
                    {exportCopied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                    {exportCopied ? 'Copied!' : 'Copy to clipboard'}
                  </button>
                  <button
                    type="button"
                    className="btn-primary text-xs"
                    disabled={includedCount === 0 && !exportIncludeExcluded}
                    onClick={handleDownloadTxt}
                  >
                    <Download size={14} aria-hidden="true" /> Download .txt
                  </button>
                </div>
              </div>
            </div>
          )
        })()}
      </Modal>
    </div>
  )
}

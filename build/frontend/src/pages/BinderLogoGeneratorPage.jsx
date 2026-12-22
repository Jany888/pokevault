import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  Bookmark,
  BookOpen,
  Download,
  FileCode2,
  FileText,
  Layers,
  Palette,
  Plus,
  Printer,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Type,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import toast from 'react-hot-toast'
import {
  getApiErrorMessage,
  getOfficialCollections,
  uploadBinderArtwork,
} from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import PublicToolDisabledNotice from '../components/tools/PublicToolDisabledNotice'
import SearchableSelect from '../components/ui/SearchableSelect'
import Checkbox from '../components/ui/Checkbox'
import PageContainer from '../components/ui/PageContainer'
import PageHeader from '../components/ui/PageHeader'
import SegmentedControl from '../components/ui/SegmentedControl'
import SectionTabs from '../components/ui/SectionTabs'
import { resolveSetImageUrl } from '../utils/imageUrl'
import { triggerFileDownload } from '../utils/binderLocalStore'
import {
  BINDER_SURFACE_SWATCHES,
  COVER_SIZE_PRESETS,
  CURATED_LOGO_FONTS,
  EMBLEM_OPTIONS,
  FRAME_STYLES,
  LOGO_STYLE_PRESETS,
  PAPER_SIZES,
  SPINE_PRESETS,
  analyzeSpinePdfFit,
  applyLogoPreset,
  applyLogoToPublicBinderCover,
  createDefaultLogoConfig,
  downloadBatchSpineSheetPdf,
  downloadBinderLogoPdf,
  downloadBinderLogoPng,
  downloadBinderLogoSvg,
  ensureLogoFontsLoaded,
  getExportPixelSize,
  getLogicalCanvasSize,
  getPhysicalSizeMm,
  loadCustomFontFile,
  loadDefaultLogoSizes,
  loadLogoDraft,
  loadSavedLogoTemplates,
  loadSpinePrintQueue,
  normalizeLogoConfig,
  parseLogoFile,
  planBatchSpineLayout,
  renderBinderLogoToCanvas,
  renderLogoAsUploadFile,
  saveDefaultLogoSize,
  saveLogoDraft,
  saveLogoTemplates,
  saveSpinePrintQueue,
  serializeLogoFile,
} from '../utils/binderLogoRenderer'

const CONTROL_TABS = [
  { id: 'text', label: 'Text & Size', icon: Type },
  { id: 'style', label: 'Font & Fill', icon: Palette },
  { id: 'borders', label: 'Borders & 3D', icon: Layers },
  { id: 'emblem', label: 'Frame & Icon', icon: Sparkles },
]

const SPINE_ZOOM_MIN = 1
const SPINE_ZOOM_MAX = 4.5
const SPINE_ZOOM_STEP = 0.5
const SPINE_BASE_HEIGHT_PX = 420

const CHECKERBOARD_STYLE = {
  backgroundColor: '#111827',
  backgroundImage:
    'linear-gradient(45deg, rgba(255,255,255,0.08) 25%, transparent 25%), ' +
    'linear-gradient(-45deg, rgba(255,255,255,0.08) 25%, transparent 25%), ' +
    'linear-gradient(45deg, transparent 75%, rgba(255,255,255,0.08) 75%), ' +
    'linear-gradient(-45deg, transparent 75%, rgba(255,255,255,0.08) 75%)',
  backgroundSize: '20px 20px',
  backgroundPosition: '0 0, 0 10px, 10px -10px, -10px 0px',
}

function RangeSlider({ label, value, min, max, step = 1, unit = '', onChange }) {
  return (
    <label className="block space-y-1 text-xs">
      <span className="flex items-center justify-between gap-2 text-text-secondary">
        <span>{label}</span>
        <span className="font-mono text-[11px] font-bold tabular-nums text-text-primary">
          {value}{unit}
        </span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={event => onChange(Number(event.target.value))}
        className="w-full accent-brand-red"
      />
    </label>
  )
}

function ColorSwatchInput({ label, value, onChange }) {
  return (
    <label className="block space-y-1 text-xs text-text-secondary">
      <span className="block truncate">{label}</span>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          aria-label={label}
          value={value}
          onChange={event => onChange(event.target.value)}
          className="h-9 w-10 shrink-0 cursor-pointer rounded-lg border border-border bg-transparent p-0.5"
        />
        <input
          type="text"
          aria-label={`${label} hex`}
          value={value}
          onChange={event => {
            const v = event.target.value.trim()
            if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toLowerCase())
          }}
          onBlur={event => {
            const v = event.target.value.trim()
            if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toLowerCase())
          }}
          className="input h-9 min-w-0 flex-1 font-mono text-xs"
        />
      </div>
    </label>
  )
}

export default function BinderLogoGeneratorPage() {
  const { user } = useAuth()
  const { settings } = useSettings()
  if (!user && settings.public_logo_generator_enabled === 'false') {
    return <PublicToolDisabledNotice title="Binder Logo Generator" />
  }
  return <BinderLogoGeneratorInner />
}

function BinderLogoGeneratorInner() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [searchParams] = useSearchParams()
  const scopeId = useId()

  const [config, setConfig] = useState(() => {
    const draft = loadLogoDraft()
    const paramTitle = searchParams.get('title')
    const paramMode = searchParams.get('mode')
    if (paramTitle || paramMode) {
      return normalizeLogoConfig({
        ...draft,
        ...(paramMode === 'cover' || paramMode === 'spine' ? { mode: paramMode } : {}),
        ...(paramTitle ? { title: paramTitle.slice(0, 120) } : {}),
      })
    }
    return draft
  })
  const [activeTab, setActiveTab] = useState('text')
  const [presetGroup, setPresetGroup] = useState('Signature')
  const [fontsReady, setFontsReady] = useState(false)
  const [customFonts, setCustomFonts] = useState([])
  const [savedTemplates, setSavedTemplates] = useState(() => loadSavedLogoTemplates())
  const [templateName, setTemplateName] = useState('')
  const [spineQueue, setSpineQueue] = useState(() => loadSpinePrintQueue())
  const [defaultLogoSizes, setDefaultLogoSizes] = useState(() => loadDefaultLogoSizes())

  // Export options
  const [pngQuality, setPngQuality] = useState('300dpi')
  const [pngTransparent, setPngTransparent] = useState(true)
  const [pdfPaper, setPdfPaper] = useState('a4')
  const [pdfCutLines, setPdfCutLines] = useState(true)
  const [pdfCropMarks, setPdfCropMarks] = useState(true)
  const [spineOverflowMode, setSpineOverflowMode] = useState('fit')
  const [spineZoom, setSpineZoom] = useState(1)
  const [isPanning, setIsPanning] = useState(false)
  const [busyAction, setBusyAction] = useState('')

  const canvasRef = useRef(null)
  const previewViewportRef = useRef(null)
  const panStateRef = useRef(null)
  const importJsonRef = useRef(null)
  const customFontRef = useRef(null)

  const { data: officialSets = [] } = useQuery({
    queryKey: ['logo-generator-sets'],
    queryFn: () => getOfficialCollections({ lang: 'en', include_checklist: false }),
    staleTime: 5 * 60_000,
    retry: false,
  })

  // Load self-hosted display fonts lazily when tool mounts
  useEffect(() => {
    let active = true
    ensureLogoFontsLoaded().then(() => {
      if (active) setFontsReady(true)
    })
    return () => { active = false }
  }, [])

  // Auto-persist working draft in localStorage (100% browser-only)
  useEffect(() => {
    saveLogoDraft(config)
  }, [config])

  useEffect(() => {
    saveLogoTemplates(savedTemplates)
  }, [savedTemplates])

  useEffect(() => {
    saveSpinePrintQueue(spineQueue)
  }, [spineQueue])

  // Render live 60fps Canvas preview whenever config, fonts, or spine zoom update
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    let cancelled = false
    const frame = requestAnimationFrame(async () => {
      if (cancelled) return
      const logical = getLogicalCanvasSize(config)
      const zoomScale = config.mode === 'spine' ? Math.min(2.5, Math.max(1, spineZoom)) : 1
      await renderBinderLogoToCanvas(canvas, config, {
        width: Math.round(logical.width * zoomScale),
        height: Math.round(logical.height * zoomScale),
      })
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [config, fontsReady, customFonts, spineZoom])

  const applySpineZoom = nextZoomOrUpdater => {
    const viewport = previewViewportRef.current
    const prevRelX = viewport && viewport.scrollWidth > 0
      ? (viewport.scrollLeft + viewport.clientWidth / 2) / viewport.scrollWidth
      : 0.5
    const prevRelY = viewport && viewport.scrollHeight > 0
      ? (viewport.scrollTop + viewport.clientHeight / 2) / viewport.scrollHeight
      : 0.5

    setSpineZoom(prev => {
      const raw = typeof nextZoomOrUpdater === 'function' ? nextZoomOrUpdater(prev) : nextZoomOrUpdater
      const clamped = Math.max(SPINE_ZOOM_MIN, Math.min(SPINE_ZOOM_MAX, Number(raw) || SPINE_ZOOM_MIN))
      return Math.round(clamped * 100) / 100
    })

    if (viewport) {
      requestAnimationFrame(() => {
        const el = previewViewportRef.current
        if (!el) return
        el.scrollLeft = Math.max(0, prevRelX * el.scrollWidth - el.clientWidth / 2)
        el.scrollTop = Math.max(0, prevRelY * el.scrollHeight - el.clientHeight / 2)
      })
    }
  }

  const handleSpineWheel = event => {
    if (config.mode !== 'spine' || !event.ctrlKey) return
    event.preventDefault()
    const delta = event.deltaY < 0 ? 0.25 : -0.25
    applySpineZoom(prev => prev + delta)
  }

  const handleSpinePointerDown = event => {
    if (config.mode !== 'spine' || spineZoom <= 1 || event.button !== 0) return
    const viewport = previewViewportRef.current
    if (!viewport) return
    panStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: viewport.scrollLeft,
      scrollTop: viewport.scrollTop,
      dragging: false,
    }
  }

  const handleSpinePointerMove = event => {
    const pan = panStateRef.current
    const viewport = previewViewportRef.current
    if (!pan || !viewport) return
    const dx = event.clientX - pan.startX
    const dy = event.clientY - pan.startY
    if (!pan.dragging && Math.hypot(dx, dy) > 3) {
      pan.dragging = true
      setIsPanning(true)
      event.currentTarget.setPointerCapture?.(pan.pointerId)
    }
    if (pan.dragging) {
      viewport.scrollLeft = pan.scrollLeft - dx
      viewport.scrollTop = pan.scrollTop - dy
    }
  }

  const handleSpinePointerUp = event => {
    if (!panStateRef.current) return
    const wasDragging = panStateRef.current.dragging
    panStateRef.current = null
    if (wasDragging) {
      setIsPanning(false)
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    }
  }

  const updateConfig = patch => {
    setConfig(prev => normalizeLogoConfig(typeof patch === 'function' ? patch(prev) : { ...prev, ...patch }))
  }

  const physicalSize = useMemo(() => getPhysicalSizeMm(config), [config])
  const exportPx = useMemo(() => getExportPixelSize(config, pngQuality), [config, pngQuality])
  const pdfFit = useMemo(
    () => analyzeSpinePdfFit(physicalSize.widthMm, physicalSize.heightMm, pdfPaper),
    [physicalSize.widthMm, physicalSize.heightMm, pdfPaper],
  )
  const batchLayout = useMemo(
    () => planBatchSpineLayout(
      spineQueue.map(item => ({
        id: item.id,
        label: item.label,
        widthMm: item.config?.spineWidthMm || 38,
        heightMm: item.config?.spineHeightMm || 290,
      })),
      { paperId: pdfPaper, overflowMode: spineOverflowMode },
    ),
    [spineQueue, pdfPaper, spineOverflowMode],
  )

  const setOptions = useMemo(() => {
    const opts = [{ value: '', label: 'None (custom text only)' }]
    for (const item of officialSets || []) {
      const code = item.abbreviation || item.tcg_set_id || ''
      const suffix = code ? ` (${code})` : ''
      opts.push({ value: String(item.id), label: `${item.name}${suffix}` })
    }
    return opts
  }, [officialSets])

  const allFonts = useMemo(() => [...CURATED_LOGO_FONTS, ...customFonts], [customFonts])
  const visiblePresets = useMemo(
    () => LOGO_STYLE_PRESETS.filter(p => p.group === presetGroup),
    [presetGroup],
  )
  const activeSurface = useMemo(
    () => BINDER_SURFACE_SWATCHES.find(s => s.id === config.surfacePreview) || BINDER_SURFACE_SWATCHES[0],
    [config.surfacePreview],
  )

  const handleSelectOfficialSet = setId => {
    if (!setId) {
      updateConfig({
        selectedSetId: null,
        selectedSetName: '',
        selectedSetCode: '',
        selectedSetLogoUrl: null,
        selectedSetSymbolUrl: null,
        ...(config.emblem === 'set_symbol' ? { emblem: 'pokeball' } : {}),
      })
      return
    }
    const found = (officialSets || []).find(item => String(item.id) === String(setId))
    if (!found) return
    const code = (found.abbreviation || found.tcg_set_id || '').toUpperCase()
    const total = found.printed_total || found.total || found.checklist?.entry_count
    const year = found.release_date ? String(found.release_date).slice(0, 4) : ''
    const subtitleParts = [code, total ? `${total} CARDS` : year, 'EN'].filter(Boolean)
    const logoUrl = resolveSetImageUrl(found, 'logo')
    const symbolUrl = resolveSetImageUrl(found, 'symbol')
    const savedSize = defaultLogoSizes[config.mode]
    updateConfig({
      selectedSetId: String(found.id),
      selectedSetName: found.name || '',
      selectedSetCode: code,
      selectedSetLogoUrl: logoUrl,
      selectedSetSymbolUrl: symbolUrl,
      eyebrow: found.series || code || 'OFFICIAL SET',
      title: found.name || config.title,
      subtitle: subtitleParts.join(' · '),
      emblem: (logoUrl || symbolUrl) ? 'set_symbol' : config.emblem,
      ...(savedSize ? { emblemSize: savedSize } : {}),
    })
    toast.success(`Filled from ${found.name}`)
  }

  const handlePickCollectionLogoOnly = setId => {
    if (!setId) {
      updateConfig({ selectedSetId: null, selectedSetName: '', selectedSetLogoUrl: null, selectedSetSymbolUrl: null })
      return
    }
    const found = officialSets.find(s => String(s.id) === String(setId))
    if (!found) return
    const logoUrl = resolveSetImageUrl(found, 'logo')
    const symbolUrl = resolveSetImageUrl(found, 'symbol')
    const savedSize = defaultLogoSizes[config.mode]
    updateConfig({
      emblem: 'set_symbol',
      selectedSetId: String(found.id),
      selectedSetName: found.name || '',
      selectedSetLogoUrl: logoUrl,
      selectedSetSymbolUrl: symbolUrl,
      ...(savedSize ? { emblemSize: savedSize } : {}),
    })
  }

  const handleModeChange = nextMode => {
    if (nextMode === config.mode) return
    setSpineZoom(1)
    const modeDefaultSize = defaultLogoSizes[nextMode]
    updateConfig(prev => ({
      ...prev,
      mode: nextMode,
      ...(prev.emblem === 'set_symbol' && modeDefaultSize ? { emblemSize: modeDefaultSize } : {}),
      // Give spines a solid/plaque strip by default if currently transparent so cut guides look crisp
      frameStyle: nextMode === 'spine' && prev.frameStyle === 'transparent' ? 'plaque' : prev.frameStyle,
    }))
  }

  const handleCustomFontUpload = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const loaded = await loadCustomFontFile(file)
      setCustomFonts(prev => {
        const filtered = prev.filter(item => item.id !== loaded.id)
        return [...filtered, loaded]
      })
      updateConfig({ fontFamily: loaded.id, fontWeight: loaded.weight })
      toast.success(`Loaded "${loaded.id}" in browser memory`)
    } catch (err) {
      toast.error(err?.message || 'Could not load font file')
    }
  }

  const handleExportJson = () => {
    const json = serializeLogoFile(config)
    const slug = String(config.title || 'binder-logo').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'binder-logo'
    triggerFileDownload(json, `${slug}.pokevault-logo.json`, 'application/json;charset=utf-8')
    toast.success('Exported .pokevault-logo.json')
  }

  const handleImportJson = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const parsed = parseLogoFile(text)
      setConfig(parsed.config)
      toast.success(`Imported "${parsed.name}"`)
    } catch (err) {
      toast.error(err?.message || 'Invalid logo file')
    }
  }

  const handleDownloadPng = async () => {
    setBusyAction('png')
    try {
      await downloadBinderLogoPng(config, { quality: pngQuality, transparent: pngTransparent })
      toast.success(`Downloaded ${exportPx.width}×${exportPx.height} PNG`)
    } catch (err) {
      toast.error(err?.message || 'Could not export PNG')
    } finally {
      setBusyAction('')
    }
  }

  const handleDownloadSvg = () => {
    try {
      downloadBinderLogoSvg(config)
      toast.success('Downloaded SVG vector')
    } catch (err) {
      toast.error(err?.message || 'Could not export SVG')
    }
  }

  const handleDownloadPdf = async () => {
    setBusyAction('pdf')
    try {
      await downloadBinderLogoPdf(config, {
        paperId: pdfPaper,
        cutLines: pdfCutLines,
        cropMarks: pdfCropMarks,
        overflowMode: spineOverflowMode,
      })
      toast.success(`Downloaded print-ready ${PAPER_SIZES[pdfPaper].id.toUpperCase()} PDF`)
    } catch (err) {
      toast.error(err?.message || 'Could not generate PDF')
    } finally {
      setBusyAction('')
    }
  }

  const handleAddToSpineQueue = () => {
    const spineCfg = normalizeLogoConfig({ ...config, mode: 'spine' })
    const cleanTitle = String(spineCfg.title || 'Binder Spine').replace(/\s+/g, ' ').trim().slice(0, 48)
    const entry = {
      id: `spine_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      label: cleanTitle,
      config: spineCfg,
    }
    setSpineQueue(prev => [...prev, entry])
    toast.success(`Added "${cleanTitle}" to Batch Spine Sheet`)
  }

  const handleDownloadBatchPdf = async () => {
    setBusyAction('batch-pdf')
    try {
      await downloadBatchSpineSheetPdf(spineQueue, {
        paperId: pdfPaper,
        cutLines: pdfCutLines,
        cropMarks: pdfCropMarks,
        overflowMode: spineOverflowMode,
      })
      toast.success(`Downloaded batch PDF (${spineQueue.length} spine${spineQueue.length === 1 ? '' : 's'})`)
    } catch (err) {
      toast.error(err?.message || 'Could not generate batch spine PDF')
    } finally {
      setBusyAction('')
    }
  }

  const handleUseAsPublicBinderCover = async () => {
    setBusyAction('binder-cover')
    try {
      const art = await applyLogoToPublicBinderCover(config, {
        includeSurfaceBackground: activeSurface.color !== null,
      })
      toast.success(`Applied "${art.name}" as Binder Planner front cover!`)
      navigate('/binder-planner')
    } catch (err) {
      toast.error(err?.message || 'Could not save cover to local Binder Planner')
    } finally {
      setBusyAction('')
    }
  }

  const handleSaveToAdminArtworks = async () => {
    setBusyAction('admin-artwork')
    try {
      const payload = await renderLogoAsUploadFile(config, {
        includeSurfaceBackground: activeSurface.color !== null && !pngTransparent,
      })
      await uploadBinderArtwork(payload)
      queryClient.invalidateQueries({ queryKey: ['binder-planner-artworks'] })
      toast.success(`Saved "${payload.name}" to Admin Artwork Manager (Generated Logos)`)
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Could not upload artwork'))
    } finally {
      setBusyAction('')
    }
  }

  const handleSaveTemplate = () => {
    const label = templateName.trim() || String(config.title || 'My Style').replace(/\s+/g, ' ').trim().slice(0, 40)
    const item = {
      id: `tpl_${Date.now().toString(36)}`,
      name: label,
      config: normalizeLogoConfig(config),
    }
    setSavedTemplates(prev => [item, ...prev.slice(0, 19)])
    setTemplateName('')
    toast.success(`Saved style "${label}" in this browser`)
  }

  const previewSurfaceStyle = activeSurface.color
    ? { backgroundColor: activeSurface.color }
    : CHECKERBOARD_STYLE

  return (
    <PageContainer size="wide">
      <PageHeader
        icon={Sparkles}
        title="Binder Logo Generator"
        subtitle="Create custom Pokémon-themed binder cover emblems and exact-millimeter spine labels with multi-layer borders, offline fonts, and print-ready cut guides."
        badge={!user && (
          <span className="inline-flex items-center gap-1 rounded-full border border-border bg-bg-card px-2.5 py-0.5 text-[11px] font-semibold text-text-secondary">
            <ShieldCheck size={12} className="text-green" aria-hidden="true" />
            Browser-only · nothing saved on server
          </span>
        )}
        actions={(
          <>
            <input
              ref={importJsonRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={handleImportJson}
            />
            <button
              type="button"
              className="btn-secondary-sm whitespace-nowrap"
              onClick={() => importJsonRef.current?.click()}
            >
              <Upload size={14} aria-hidden="true" /> Import .json
            </button>
            <button
              type="button"
              className="btn-secondary-sm whitespace-nowrap"
              onClick={handleExportJson}
            >
              <Download size={14} aria-hidden="true" /> Export .json
            </button>
            <button
              type="button"
              className="btn-ghost-sm whitespace-nowrap"
              onClick={() => {
                setSpineZoom(1)
                setConfig(createDefaultLogoConfig())
                toast.success('Reset to default logo')
              }}
            >
              <RotateCcw size={14} aria-hidden="true" /> Reset
            </button>
          </>
        )}
      />

      {/* Mode Switcher */}
      <SegmentedControl
        mode="tablist"
        ariaLabel="Logo canvas mode"
        value={config.mode}
        onChange={handleModeChange}
        fullWidth
        className="sm:w-auto"
        options={[
          { value: 'cover', label: 'Front Cover Logo', description: 'Emblem / cover plaque' },
          { value: 'spine', label: 'Binder Spine Label', description: 'Exact mm shelf strip' },
        ]}
      />

      {/* Main 2-Column Studio */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)] lg:items-start">
        {/* LEFT COLUMN: Sticky Live Preview + Export Dock + Batch Spine Sheet */}
        <div className="space-y-4 lg:sticky lg:top-16">
          <section className="overflow-hidden rounded-2xl border border-border bg-bg-card shadow-sm" aria-label="Live logo preview">
            {/* Surface preview bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-bg-elevated/40 px-3.5 py-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[11px] font-semibold text-text-muted">Binder surface:</span>
                {BINDER_SURFACE_SWATCHES.map(swatch => {
                  const selected = config.surfacePreview === swatch.id
                  return (
                    <button
                      key={swatch.id}
                      type="button"
                      title={swatch.label}
                      aria-label={`Preview on ${swatch.label} surface`}
                      aria-pressed={selected}
                      onClick={() => updateConfig({ surfacePreview: swatch.id })}
                      className={`size-5 rounded-full border-2 transition-transform sm:size-6 ${
                        selected ? 'scale-110 border-brand-red ring-2 ring-brand-red/30' : 'border-white/25 hover:scale-105'
                      }`}
                      style={swatch.color ? { backgroundColor: swatch.color } : CHECKERBOARD_STYLE}
                    />
                  )
                })}
              </div>
              <span className="font-mono text-[11px] text-text-muted tabular-nums">
                {physicalSize.widthMm} × {physicalSize.heightMm} mm · {exportPx.width}×{exportPx.height}px
              </span>
            </div>

            {/* Spine Zoom Toolbar */}
            {config.mode === 'spine' && (
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-bg-elevated/25 px-3.5 py-2"
                aria-label="Spine preview zoom controls"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-text-muted">Zoom:</span>
                  <button
                    type="button"
                    aria-label="Zoom out spine preview"
                    disabled={spineZoom <= SPINE_ZOOM_MIN}
                    onClick={() => applySpineZoom(prev => prev - SPINE_ZOOM_STEP)}
                    className="btn-secondary-sm min-w-8 px-2 disabled:opacity-40"
                  >
                    <ZoomOut size={14} aria-hidden="true" />
                  </button>
                  <input
                    type="range"
                    aria-label="Spine zoom level"
                    min={Math.round(SPINE_ZOOM_MIN * 100)}
                    max={Math.round(SPINE_ZOOM_MAX * 100)}
                    step={25}
                    value={Math.round(spineZoom * 100)}
                    onChange={event => applySpineZoom(Number(event.target.value) / 100)}
                    className="w-24 accent-brand-red sm:w-32"
                  />
                  <button
                    type="button"
                    aria-label="Zoom in spine preview"
                    disabled={spineZoom >= SPINE_ZOOM_MAX}
                    onClick={() => applySpineZoom(prev => prev + SPINE_ZOOM_STEP)}
                    className="btn-secondary-sm min-w-8 px-2 disabled:opacity-40"
                  >
                    <ZoomIn size={14} aria-hidden="true" />
                  </button>
                  <span
                    data-testid="spine-zoom-value"
                    className="min-w-[3.25rem] text-center font-mono text-[11px] font-bold tabular-nums text-text-primary"
                  >
                    {Math.round(spineZoom * 100)}%
                  </span>
                  <button
                    type="button"
                    aria-label="Reset spine zoom to fit"
                    disabled={spineZoom <= SPINE_ZOOM_MIN}
                    onClick={() => applySpineZoom(SPINE_ZOOM_MIN)}
                    className="btn-ghost-sm px-2.5 text-[11px] disabled:opacity-40"
                  >
                    Fit
                  </button>
                </div>
                <span className="hidden text-[11px] text-text-muted sm:inline">
                  {spineZoom > 1 ? 'Drag or scroll to pan · Double-click to reset' : 'Double-click or Ctrl+scroll to zoom'}
                </span>
              </div>
            )}

            {/* Canvas Stage */}
            <div
              ref={previewViewportRef}
              onWheel={handleSpineWheel}
              onPointerDown={handleSpinePointerDown}
              onPointerMove={handleSpinePointerMove}
              onPointerUp={handleSpinePointerUp}
              onPointerCancel={handleSpinePointerUp}
              onDoubleClick={config.mode === 'spine'
                ? () => applySpineZoom(prev => (prev > 1.05 ? SPINE_ZOOM_MIN : 2.5))
                : undefined}
              className={
                config.mode === 'spine'
                  ? `relative flex h-[452px] overflow-auto p-4 sm:p-6 ${
                      spineZoom > 1 ? (isPanning ? 'cursor-grabbing select-none' : 'cursor-grab') : ''
                    }`
                  : 'relative flex min-h-[260px] items-center justify-center p-4 sm:min-h-[340px] sm:p-6'
              }
              style={previewSurfaceStyle}
            >
              <canvas
                ref={canvasRef}
                data-testid="logo-preview-canvas"
                aria-label={`${config.mode === 'spine' ? 'Binder spine' : 'Binder front cover'} logo preview`}
                className={
                  config.mode === 'spine'
                    ? 'm-auto shrink-0 rounded shadow-2xl ring-1 ring-white/15'
                    : 'max-h-[380px] w-full max-w-full object-contain drop-shadow-xl'
                }
                style={
                  config.mode === 'spine'
                    ? {
                        height: `${Math.round(SPINE_BASE_HEIGHT_PX * spineZoom)}px`,
                        width: 'auto',
                        maxHeight: spineZoom <= 1 ? `${SPINE_BASE_HEIGHT_PX}px` : 'none',
                        maxWidth: spineZoom <= 1 ? '100%' : 'none',
                      }
                    : undefined
                }
              />
            </div>

            {/* Long Spine Overflow Warning (Q5) */}
            {config.mode === 'spine' && pdfFit.needsOverflowHandling && (
              <div
                role="status"
                className="flex flex-col gap-2 border-t border-yellow/30 bg-yellow/10 px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-start gap-2 text-text-primary">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0 text-yellow" aria-hidden="true" />
                  <p>
                    <strong>{physicalSize.widthMm} × {physicalSize.heightMm} mm</strong> exceeds {pdfFit.paper.label.split(' ')[0]} printable height ({pdfFit.printableHeightMm} mm).
                    Choose <strong>Fit to {pdfFit.recommendedFitHeightMm} mm</strong> or <strong>Split into 2 aligned strips</strong> ({pdfFit.splitPartHeightMm} mm each).
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSpineOverflowMode('fit')}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      spineOverflowMode === 'fit'
                        ? 'border-brand-red bg-brand-red text-brand-contrast'
                        : 'border-border bg-bg-card text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    Fit to {pdfFit.recommendedFitHeightMm} mm
                  </button>
                  <button
                    type="button"
                    onClick={() => setSpineOverflowMode('split')}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      spineOverflowMode === 'split'
                        ? 'border-brand-red bg-brand-red text-brand-contrast'
                        : 'border-border bg-bg-card text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    Split 2 strips
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Export & Print Dock */}
          <section className="space-y-3 rounded-2xl border border-border bg-bg-card p-4" aria-label="Export and print controls">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-black uppercase tracking-wider text-text-secondary">
                Export & Print (100% Client-Side)
              </h2>
              <span className="text-[11px] text-text-muted">Print PDFs at 100% / Actual Size</span>
            </div>

            {/* Print & PNG settings row */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="text-xs text-text-secondary">
                PNG Resolution
                <select
                  className="select mt-1 w-full text-xs"
                  value={pngQuality}
                  onChange={e => setPngQuality(e.target.value)}
                >
                  <option value="300dpi">Exact 300 DPI ({getExportPixelSize(config, '300dpi').width}×{getExportPixelSize(config, '300dpi').height}px)</option>
                  <option value="2048px">High-Res 2048px</option>
                  <option value="1080px">Standard 1080px</option>
                </select>
              </label>

              <label className="text-xs text-text-secondary">
                PDF Paper Size
                <select
                  className="select mt-1 w-full text-xs"
                  value={pdfPaper}
                  onChange={e => setPdfPaper(e.target.value)}
                >
                  {Object.values(PAPER_SIZES).map(p => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-text-secondary">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <Checkbox checked={pngTransparent} onChange={e => setPngTransparent(e.target.checked)} />
                <span>Transparent PNG background</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2">
                <Checkbox checked={pdfCutLines} onChange={e => setPdfCutLines(e.target.checked)} />
                <span>Dashed cut lines</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2">
                <Checkbox checked={pdfCropMarks} onChange={e => setPdfCropMarks(e.target.checked)} />
                <span>Corner crop marks</span>
              </label>
            </div>

            {/* Download Buttons */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                className="btn-primary justify-center text-xs"
                disabled={Boolean(busyAction)}
                onClick={handleDownloadPng}
              >
                <Download size={14} aria-hidden="true" />
                {busyAction === 'png' ? 'Rendering…' : 'Download PNG'}
              </button>
              <button
                type="button"
                className="btn-secondary justify-center text-xs"
                disabled={Boolean(busyAction)}
                onClick={handleDownloadPdf}
              >
                <Printer size={14} aria-hidden="true" />
                {busyAction === 'pdf' ? 'Building PDF…' : 'Print PDF'}
              </button>
              <button
                type="button"
                className="btn-secondary justify-center text-xs"
                disabled={Boolean(busyAction)}
                onClick={handleDownloadSvg}
              >
                <FileCode2 size={14} aria-hidden="true" />
                Download SVG
              </button>
            </div>

            {/* Direct PokeVault Workflow Integration (Q1 & Q2) */}
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <button
                type="button"
                className="btn-secondary flex-1 justify-center whitespace-nowrap text-xs"
                disabled={Boolean(busyAction)}
                onClick={handleUseAsPublicBinderCover}
              >
                <BookOpen size={14} aria-hidden="true" />
                {busyAction === 'binder-cover' ? 'Applying…' : 'Use as Binder Cover'}
              </button>
              {user?.role === 'admin' && (
                <button
                  type="button"
                  className="btn-ghost flex-1 justify-center whitespace-nowrap border border-border text-xs"
                  disabled={Boolean(busyAction)}
                  onClick={handleSaveToAdminArtworks}
                >
                  <Save size={14} aria-hidden="true" />
                  {busyAction === 'admin-artwork' ? 'Saving…' : 'Save to Artwork Manager'}
                </button>
              )}
            </div>
          </section>

          {/* Batch Spine Print Sheet Queue (Q2) */}
          {(config.mode === 'spine' || spineQueue.length > 0) && (
            <section className="space-y-3 rounded-2xl border border-border bg-bg-card p-4" aria-label="Batch spine print sheet">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-xs font-black uppercase tracking-wider text-text-secondary">
                    Batch Spine Print Sheet ({spineQueue.length})
                  </h2>
                  <p className="text-[11px] text-text-muted">
                    Pack multiple binder spines onto one {pdfPaper.toUpperCase()} sheet to save photo paper.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-secondary whitespace-nowrap px-3 py-1.5 text-xs"
                  onClick={handleAddToSpineQueue}
                >
                  <Plus size={14} aria-hidden="true" /> Add spine to sheet
                </button>
              </div>

              {spineQueue.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border p-3 text-center text-xs text-text-muted">
                  Customize each binder spine and click <strong>Add spine to sheet</strong> to pack 4–6 spines on a single printable PDF.
                </p>
              ) : (
                <>
                  <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                    {spineQueue.map(item => (
                      <li
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-border bg-bg-elevated/40 px-3 py-2 text-xs"
                      >
                        <button
                          type="button"
                          className="min-w-0 flex-1 text-left hover:text-brand-red"
                          onClick={() => setConfig(normalizeLogoConfig(item.config))}
                          title="Load back into editor"
                        >
                          <span className="block truncate font-bold text-text-primary">{item.label}</span>
                          <span className="text-[11px] text-text-muted tabular-nums">
                            {item.config?.spineWidthMm || 38} × {item.config?.spineHeightMm || 290} mm · {item.config?.fontFamily}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${item.label} from batch sheet`}
                          className="btn-ghost p-1.5 text-text-muted hover:text-brand-red"
                          onClick={() => setSpineQueue(prev => prev.filter(q => q.id !== item.id))}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
                    <span className="text-[11px] text-text-secondary">
                      {batchLayout.totalStrips} strip{batchLayout.totalStrips === 1 ? '' : 's'} across{' '}
                      <strong>{batchLayout.pages.length} {pdfPaper.toUpperCase()} page{batchLayout.pages.length === 1 ? '' : 's'}</strong>
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className="btn-ghost px-2.5 py-1 text-xs text-brand-red"
                        onClick={() => setSpineQueue([])}
                      >
                        Clear
                      </button>
                      <button
                        type="button"
                        className="btn-primary px-3 py-1.5 text-xs"
                        disabled={Boolean(busyAction)}
                        onClick={handleDownloadBatchPdf}
                      >
                        <FileText size={14} aria-hidden="true" />
                        {busyAction === 'batch-pdf' ? 'Generating…' : 'Download Batch PDF'}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </section>
          )}
        </div>

        {/* RIGHT COLUMN: 1-Click Style Presets + Tabbed Customization Deck */}
        <div className="space-y-4">
          {/* 1-Click Style Presets */}
          <section className="space-y-2.5 rounded-2xl border border-border bg-bg-card p-4" aria-label="One-click style presets">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-black uppercase tracking-wider text-text-secondary">
                1-Click Style Presets
              </h2>
              <SegmentedControl
                size="sm"
                ariaLabel="Style preset category"
                value={presetGroup}
                onChange={setPresetGroup}
                options={[
                  { value: 'Signature', label: 'Signature (6)' },
                  { value: 'Energy', label: 'Energy Types (8)' },
                ]}
              />
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {visiblePresets.map(preset => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setConfig(prev => applyLogoPreset(prev, preset.id))
                    toast.success(`Applied "${preset.name}" preset`)
                  }}
                  className="flex items-center gap-1.5 rounded-xl border border-border bg-bg-elevated/40 px-2 py-2 text-left text-[11px] font-semibold text-text-primary transition-colors hover:border-brand-red/60 hover:bg-bg-elevated sm:gap-2 sm:px-2.5 sm:text-xs"
                >
                  <span
                    aria-hidden="true"
                    className="size-5 shrink-0 rounded-full border border-white/30"
                    style={{ background: `linear-gradient(135deg, ${preset.swatch[0]}, ${preset.swatch[1]})` }}
                  />
                  <span className="min-w-0 truncate">{preset.name}</span>
                </button>
              ))}
            </div>
          </section>

          {/* Control Section Tabs */}
          <section className="overflow-hidden rounded-2xl border border-border bg-bg-card" aria-label="Logo customization controls">
            <SectionTabs
              variant="grid"
              mode="group"
              ariaLabel="Logo editor sections"
              value={activeTab}
              onChange={setActiveTab}
              tabs={CONTROL_TABS.map(tab => ({ value: tab.id, label: tab.label, icon: tab.icon }))}
            />

            <div className="space-y-4 p-4">
              {/* TAB 1: Text & Size */}
              {activeTab === 'text' && (
                <>
                  {/* Quick-fill from Official Set (Q3) */}
                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-text-secondary">
                      Quick-fill from Official Set (optional)
                    </span>
                    <SearchableSelect
                      label="Official Set"
                      value={config.selectedSetId || ''}
                      options={setOptions}
                      onChange={handleSelectOfficialSet}
                    />
                  </div>

                  <label className="block space-y-1 text-xs text-text-secondary" htmlFor={`${scopeId}-title`}>
                    <span>Primary title (multi-line supported)</span>
                    <textarea
                      id={`${scopeId}-title`}
                      rows={2}
                      value={config.title}
                      onChange={e => updateConfig({ title: e.target.value })}
                      placeholder="OBSIDIAN FLAMES"
                      className="input w-full resize-y font-semibold"
                    />
                  </label>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block space-y-1 text-xs text-text-secondary" htmlFor={`${scopeId}-eyebrow`}>
                      <span>Top eyebrow / series</span>
                      <input
                        id={`${scopeId}-eyebrow`}
                        type="text"
                        value={config.eyebrow}
                        onChange={e => updateConfig({ eyebrow: e.target.value })}
                        placeholder="SCARLET & VIOLET"
                        className="input w-full text-xs"
                      />
                    </label>
                    <label className="block space-y-1 text-xs text-text-secondary" htmlFor={`${scopeId}-subtitle`}>
                      <span>Bottom tag / code pill</span>
                      <input
                        id={`${scopeId}-subtitle`}
                        type="text"
                        value={config.subtitle}
                        onChange={e => updateConfig({ subtitle: e.target.value })}
                        placeholder="SV3 · MASTER SET"
                        className="input w-full text-xs"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                      <Checkbox
                        checked={config.uppercase}
                        onChange={e => updateConfig({ uppercase: e.target.checked })}
                      />
                      <span>UPPERCASE text</span>
                    </label>

                    {config.mode === 'cover' && (
                      <div className="inline-flex rounded-lg border border-border bg-bg p-0.5 text-[11px]">
                        {['left', 'center', 'right'].map(align => (
                          <button
                            key={align}
                            type="button"
                            onClick={() => updateConfig({ textAlign: align })}
                            className={`rounded-md px-2.5 py-1 font-semibold capitalize ${
                              config.textAlign === align
                                ? 'bg-brand-red text-brand-contrast'
                                : 'text-text-secondary hover:text-text-primary'
                            }`}
                          >
                            {align}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Physical Dimensions (Cover vs Spine) */}
                  <div className="space-y-3 rounded-xl border border-border bg-bg-elevated/35 p-3">
                    <p className="text-xs font-bold text-text-primary">
                      {config.mode === 'spine' ? 'Binder Spine Dimensions & Orientation' : 'Front Cover Physical Size'}
                    </p>

                    {config.mode === 'spine' ? (
                      <>
                        <label className="block text-xs text-text-secondary">
                          Binder Preset
                          <select
                            className="select mt-1 w-full text-xs"
                            value={config.spinePresetId}
                            onChange={e => {
                              const preset = SPINE_PRESETS.find(p => p.id === e.target.value)
                              if (preset && preset.id !== 'custom') {
                                updateConfig({
                                  spinePresetId: preset.id,
                                  spineWidthMm: preset.widthMm,
                                  spineHeightMm: preset.heightMm,
                                })
                              } else {
                                updateConfig({ spinePresetId: 'custom' })
                              }
                            }}
                          >
                            {SPINE_PRESETS.map(p => (
                              <option key={p.id} value={p.id}>
                                {p.label}{p.id !== 'custom' ? ` (${p.widthMm} × ${p.heightMm} mm)` : ''}
                              </option>
                            ))}
                          </select>
                        </label>

                        <div className="grid grid-cols-2 gap-2.5">
                          <label className="text-xs text-text-secondary">
                            Width (mm)
                            <input
                              type="number"
                              min={15}
                              max={120}
                              value={config.spineWidthMm}
                              onChange={e => updateConfig({ spinePresetId: 'custom', spineWidthMm: Number(e.target.value) })}
                              className="input mt-1 w-full text-xs tabular-nums"
                            />
                          </label>
                          <label className="text-xs text-text-secondary">
                            Height (mm)
                            <input
                              type="number"
                              min={80}
                              max={360}
                              value={config.spineHeightMm}
                              onChange={e => updateConfig({ spinePresetId: 'custom', spineHeightMm: Number(e.target.value) })}
                              className="input mt-1 w-full text-xs tabular-nums"
                            />
                          </label>
                        </div>

                        <div className="space-y-1.5">
                          <span className="block text-xs text-text-secondary">Spine text orientation</span>
                          <div className="grid grid-cols-3 gap-1.5">
                            {[
                              { id: '90cw', label: '90° CW ↓' },
                              { id: '90ccw', label: '90° CCW ↑' },
                              { id: 'stacked', label: 'Stacked' },
                            ].map(opt => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => updateConfig({ spineOrientation: opt.id })}
                                className={`rounded-lg border px-2 py-1.5 text-xs font-bold transition-colors ${
                                  config.spineOrientation === opt.id
                                    ? 'border-brand-red bg-brand-red/15 text-brand-red'
                                    : 'border-border bg-bg-card text-text-secondary hover:text-text-primary'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                        <label className="block text-xs text-text-secondary">
                          Cover Plaque Preset
                          <select
                            className="select mt-1 w-full text-xs"
                            value={config.coverPresetId}
                            onChange={e => {
                              const preset = COVER_SIZE_PRESETS.find(p => p.id === e.target.value)
                              if (preset && preset.id !== 'custom') {
                                updateConfig({
                                  coverPresetId: preset.id,
                                  coverWidthMm: preset.widthMm,
                                  coverHeightMm: preset.heightMm,
                                })
                              } else {
                                updateConfig({ coverPresetId: 'custom' })
                              }
                            }}
                          >
                            {COVER_SIZE_PRESETS.map(p => (
                              <option key={p.id} value={p.id}>{p.label}</option>
                            ))}
                          </select>
                        </label>
                        <div className="grid grid-cols-2 gap-2.5">
                          <label className="text-xs text-text-secondary">
                            Width (mm)
                            <input
                              type="number"
                              min={40}
                              max={320}
                              value={config.coverWidthMm}
                              onChange={e => updateConfig({ coverPresetId: 'custom', coverWidthMm: Number(e.target.value) })}
                              className="input mt-1 w-full text-xs tabular-nums"
                            />
                          </label>
                          <label className="text-xs text-text-secondary">
                            Height (mm)
                            <input
                              type="number"
                              min={30}
                              max={340}
                              value={config.coverHeightMm}
                              onChange={e => updateConfig({ coverPresetId: 'custom', coverHeightMm: Number(e.target.value) })}
                              className="input mt-1 w-full text-xs tabular-nums"
                            />
                          </label>
                        </div>
                      </>
                    )}
                  </div>
                </>
              )}

              {/* TAB 2: Font & Fill */}
              {activeTab === 'style' && (
                <>
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-text-primary">Pokémon-Theme Fonts</span>
                      <div>
                        <input
                          ref={customFontRef}
                          type="file"
                          accept=".ttf,.otf,.woff,.woff2"
                          className="hidden"
                          onChange={handleCustomFontUpload}
                        />
                        <button
                          type="button"
                          className="btn-ghost px-2 py-1 text-[11px] font-semibold text-brand-red"
                          onClick={() => customFontRef.current?.click()}
                        >
                          <Upload size={12} aria-hidden="true" /> Load local font (.ttf/.otf/.woff2)
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {allFonts.map(font => {
                        const selected = config.fontFamily === font.id
                        return (
                          <button
                            key={font.id}
                            type="button"
                            onClick={() => updateConfig({ fontFamily: font.id, fontWeight: font.weight })}
                            className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                              selected
                                ? 'border-brand-red bg-brand-red/15'
                                : 'border-border bg-bg-elevated/35 hover:border-brand-red/50'
                            }`}
                          >
                            <span
                              className="block truncate text-base leading-tight text-text-primary"
                              style={{ fontFamily: font.css, fontWeight: font.weight }}
                            >
                              {font.label}
                            </span>
                            <span className="mt-0.5 block truncate text-[10px] text-text-muted">{font.vibe}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <RangeSlider
                      label="Font size"
                      value={config.fontSize}
                      min={24}
                      max={200}
                      unit="px"
                      onChange={v => updateConfig({ fontSize: v })}
                    />
                    <RangeSlider
                      label="Letter spacing"
                      value={config.letterSpacing}
                      min={-6}
                      max={28}
                      unit="px"
                      onChange={v => updateConfig({ letterSpacing: v })}
                    />
                    {config.mode === 'cover' && (
                      <>
                        <RangeSlider
                          label="Line height"
                          value={config.lineHeight}
                          min={0.85}
                          max={1.55}
                          step={0.05}
                          onChange={v => updateConfig({ lineHeight: v })}
                        />
                        <RangeSlider
                          label="Arc / Curve"
                          value={config.arcCurve}
                          min={-40}
                          max={40}
                          unit="%"
                          onChange={v => updateConfig({ arcCurve: v })}
                        />
                      </>
                    )}
                    <RangeSlider
                      label="Slant / Tilt"
                      value={config.slantDeg}
                      min={-15}
                      max={15}
                      unit="°"
                      onChange={v => updateConfig({ slantDeg: v })}
                    />
                  </div>

                  {/* Text Fill */}
                  <div className="space-y-3 rounded-xl border border-border bg-bg-elevated/35 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-text-primary">Text Fill</span>
                      <div className="inline-flex rounded-lg border border-border bg-bg p-0.5 text-[11px]">
                        {['solid', 'gradient'].map(ft => (
                          <button
                            key={ft}
                            type="button"
                            onClick={() => updateConfig({ fillType: ft })}
                            className={`rounded-md px-2.5 py-1 font-semibold capitalize ${
                              config.fillType === ft
                                ? 'bg-brand-red text-brand-contrast'
                                : 'text-text-secondary hover:text-text-primary'
                            }`}
                          >
                            {ft}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <ColorSwatchInput
                        label={config.fillType === 'gradient' ? 'Start color' : 'Fill color'}
                        value={config.fillColor1}
                        onChange={v => updateConfig({ fillColor1: v })}
                      />
                      {config.fillType === 'gradient' && (
                        <ColorSwatchInput
                          label={config.useThreeStops ? 'Middle color' : 'End color'}
                          value={config.fillColor2}
                          onChange={v => updateConfig({ fillColor2: v })}
                        />
                      )}
                    </div>

                    {config.fillType === 'gradient' && (
                      <>
                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                          <Checkbox
                            checked={config.useThreeStops}
                            onChange={e => updateConfig({ useThreeStops: e.target.checked })}
                          />
                          <span>3-stop metallic / holographic gradient</span>
                        </label>
                        {config.useThreeStops && (
                          <ColorSwatchInput
                            label="Third stop color"
                            value={config.fillColor3}
                            onChange={v => updateConfig({ fillColor3: v })}
                          />
                        )}
                        <RangeSlider
                          label="Gradient angle"
                          value={config.gradientAngle}
                          min={0}
                          max={360}
                          unit="°"
                          onChange={v => updateConfig({ gradientAngle: v })}
                        />
                      </>
                    )}
                  </div>
                </>
              )}

              {/* TAB 3: Borders & 3D */}
              {activeTab === 'borders' && (
                <>
                  {/* Inner Border (Stroke 1) */}
                  <div className="space-y-3 rounded-xl border border-border bg-bg-elevated/35 p-3">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-text-primary">
                      <Checkbox
                        checked={config.innerBorderEnabled}
                        onChange={e => updateConfig({ innerBorderEnabled: e.target.checked })}
                      />
                      <span>Inner Border (Stroke 1)</span>
                    </label>
                    {config.innerBorderEnabled && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <RangeSlider
                          label="Inner thickness"
                          value={config.innerBorderWidth}
                          min={1}
                          max={24}
                          unit="px"
                          onChange={v => updateConfig({ innerBorderWidth: v })}
                        />
                        <ColorSwatchInput
                          label="Inner border color"
                          value={config.innerBorderColor}
                          onChange={v => updateConfig({ innerBorderColor: v })}
                        />
                      </div>
                    )}
                  </div>

                  {/* Outer Border (Stroke 2) */}
                  <div className="space-y-3 rounded-xl border border-border bg-bg-elevated/35 p-3">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-text-primary">
                      <Checkbox
                        checked={config.outerBorderEnabled}
                        onChange={e => updateConfig({ outerBorderEnabled: e.target.checked })}
                      />
                      <span>Outer Border (Stroke 2)</span>
                    </label>
                    {config.outerBorderEnabled && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <RangeSlider
                          label="Outer thickness"
                          value={config.outerBorderWidth}
                          min={1}
                          max={36}
                          unit="px"
                          onChange={v => updateConfig({ outerBorderWidth: v })}
                        />
                        <ColorSwatchInput
                          label="Outer border color"
                          value={config.outerBorderColor}
                          onChange={v => updateConfig({ outerBorderColor: v })}
                        />
                      </div>
                    )}
                  </div>

                  {/* Depth & Shadow */}
                  <div className="space-y-3 rounded-xl border border-border bg-bg-elevated/35 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-text-primary">Depth & Shadow</span>
                      <div className="inline-flex rounded-lg border border-border bg-bg p-0.5 text-[11px]">
                        {[
                          { id: 'none', label: 'None' },
                          { id: 'shadow', label: 'Drop Shadow' },
                          { id: 'extrusion', label: '3D Extrude' },
                        ].map(opt => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => updateConfig({ depthMode: opt.id })}
                            className={`rounded-md px-2.5 py-1 font-semibold ${
                              config.depthMode === opt.id
                                ? 'bg-brand-red text-brand-contrast'
                                : 'text-text-secondary hover:text-text-primary'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {config.depthMode === 'shadow' && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <ColorSwatchInput
                          label="Shadow color"
                          value={config.shadowColor}
                          onChange={v => updateConfig({ shadowColor: v })}
                        />
                        <RangeSlider
                          label="Shadow opacity"
                          value={Math.round(config.shadowOpacity * 100)}
                          min={0}
                          max={100}
                          unit="%"
                          onChange={v => updateConfig({ shadowOpacity: v / 100 })}
                        />
                        <RangeSlider
                          label="Offset X"
                          value={config.shadowOffsetX}
                          min={-24}
                          max={24}
                          unit="px"
                          onChange={v => updateConfig({ shadowOffsetX: v })}
                        />
                        <RangeSlider
                          label="Offset Y"
                          value={config.shadowOffsetY}
                          min={-24}
                          max={24}
                          unit="px"
                          onChange={v => updateConfig({ shadowOffsetY: v })}
                        />
                        <RangeSlider
                          label="Blur"
                          value={config.shadowBlur}
                          min={0}
                          max={40}
                          unit="px"
                          onChange={v => updateConfig({ shadowBlur: v })}
                        />
                      </div>
                    )}

                    {config.depthMode === 'extrusion' && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <RangeSlider
                          label="3D depth"
                          value={config.extrusionDepth}
                          min={1}
                          max={18}
                          unit="px"
                          onChange={v => updateConfig({ extrusionDepth: v })}
                        />
                        <ColorSwatchInput
                          label="Extrusion color"
                          value={config.extrusionColor}
                          onChange={v => updateConfig({ extrusionColor: v })}
                        />
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* TAB 4: Emblem & Frame */}
              {activeTab === 'emblem' && (
                <>
                  <div className="space-y-3 rounded-xl border border-border bg-bg-elevated/35 p-3">
                    <span className="block text-xs font-bold text-text-primary">Emblem / Collection Logo</span>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {EMBLEM_OPTIONS.map(opt => {
                        const hasOfficialLogo = Boolean(config.selectedSetLogoUrl || config.selectedSetSymbolUrl || config.selectedSetId || officialSets.length > 0)
                        const disabled = opt.id === 'set_symbol' && !hasOfficialLogo
                        const selected = config.emblem === opt.id
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={disabled}
                            onClick={() => updateConfig({ emblem: opt.id })}
                            className={`rounded-lg border px-2 py-1.5 text-left text-[11px] font-semibold transition-colors disabled:opacity-40 ${
                              selected
                                ? 'border-brand-red bg-brand-red/15 text-brand-red'
                                : 'border-border bg-bg-card text-text-secondary hover:text-text-primary'
                            }`}
                          >
                            {opt.label}
                          </button>
                        )
                      })}
                    </div>

                    {config.emblem === 'set_symbol' && officialSets.length > 0 && (
                      <label className="block space-y-1 text-xs text-text-secondary">
                        <span>Official Collection Logo</span>
                        <select
                          aria-label="Official Collection Logo"
                          className="select-sm w-full text-xs"
                          value={config.selectedSetId || ''}
                          onChange={e => handlePickCollectionLogoOnly(e.target.value)}
                        >
                          <option value="">Choose an official collection logo…</option>
                          {officialSets.map(item => (
                            <option key={item.id} value={item.id}>
                              {item.name} {item.abbreviation ? `(${item.abbreviation})` : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    {config.emblem === 'set_symbol' && (config.selectedSetLogoUrl || config.selectedSetSymbolUrl) && (
                      <div className="flex items-center gap-3 rounded-xl border border-border bg-bg-card px-3 py-2">
                        <img
                          src={config.selectedSetLogoUrl || config.selectedSetSymbolUrl}
                          alt={`${config.selectedSetName || 'Official collection'} logo`}
                          className="h-10 w-24 shrink-0 object-contain"
                        />
                        <div className="min-w-0 flex-1 text-[11px]">
                          <p className="truncate font-bold text-text-primary">{config.selectedSetName || 'Official Collection'}</p>
                          <p className="text-text-muted">Uses the official Collection logo image from Collections.</p>
                        </div>
                      </div>
                    )}

                    {config.emblem !== 'none' && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <RangeSlider
                            label={config.emblem === 'set_symbol' && config.mode === 'spine' ? 'Collection logo width' : 'Emblem / logo size'}
                            value={config.emblem === 'set_symbol' && config.mode === 'spine' ? Math.min(100, config.emblemSize) : config.emblemSize}
                            min={25}
                            max={config.emblem === 'set_symbol' && config.mode === 'spine' ? 100 : 180}
                            unit={config.emblem === 'set_symbol' && config.mode === 'spine' ? '%' : 'px'}
                            onChange={v => updateConfig({ emblemSize: v })}
                          />
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="text-text-muted">
                              Default ({config.mode}): <strong className="font-mono text-text-primary">{defaultLogoSizes[config.mode]}{config.emblem === 'set_symbol' && config.mode === 'spine' ? '%' : 'px'}</strong>
                            </span>
                            <button
                              type="button"
                              className="btn-ghost-sm h-auto min-h-0 px-2 py-0.5 text-[11px] font-semibold text-brand-red"
                              onClick={() => {
                                const next = saveDefaultLogoSize(config.mode, config.emblemSize)
                                setDefaultLogoSizes(next)
                                toast.success(`Saved default ${config.mode} logo size (${config.emblemSize})`)
                              }}
                            >
                              Set as default
                            </button>
                          </div>
                        </div>
                        {config.emblem !== 'set_symbol' && (
                          <ColorSwatchInput
                            label="Emblem accent"
                            value={config.emblemColor}
                            onChange={v => updateConfig({ emblemColor: v })}
                          />
                        )}
                        {config.mode === 'cover' && (
                          <div className="space-y-1 sm:col-span-2">
                            <span className="block text-xs text-text-secondary">Emblem position</span>
                            <div className="grid grid-cols-3 gap-1.5">
                              {['top', 'left', 'right'].map(pos => (
                                <button
                                  key={pos}
                                  type="button"
                                  onClick={() => updateConfig({ emblemPosition: pos })}
                                  className={`rounded-lg border px-2 py-1.5 text-xs font-bold capitalize ${
                                    config.emblemPosition === pos
                                      ? 'border-brand-red bg-brand-red/15 text-brand-red'
                                      : 'border-border bg-bg-card text-text-secondary'
                                  }`}
                                >
                                  {pos}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Background Frame */}
                  <div className="space-y-3 rounded-xl border border-border bg-bg-elevated/35 p-3">
                    <span className="block text-xs font-bold text-text-primary">Background Frame / Strip</span>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {FRAME_STYLES.map(fs => (
                        <button
                          key={fs.id}
                          type="button"
                          onClick={() => updateConfig({ frameStyle: fs.id })}
                          className={`rounded-lg border px-2 py-1.5 text-left text-[11px] font-semibold ${
                            config.frameStyle === fs.id
                              ? 'border-brand-red bg-brand-red/15 text-brand-red'
                              : 'border-border bg-bg-card text-text-secondary hover:text-text-primary'
                          }`}
                        >
                          {fs.label}
                        </button>
                      ))}
                    </div>

                    {config.frameStyle !== 'transparent' && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <ColorSwatchInput
                          label="Background color 1"
                          value={config.bgColor1}
                          onChange={v => updateConfig({ bgColor1: v })}
                        />
                        <ColorSwatchInput
                          label="Background color 2"
                          value={config.bgColor2}
                          onChange={v => updateConfig({ bgColor2: v })}
                        />
                        <ColorSwatchInput
                          label="Frame border color"
                          value={config.bgBorderColor}
                          onChange={v => updateConfig({ bgBorderColor: v })}
                        />
                        <RangeSlider
                          label="Frame border width"
                          value={config.bgBorderWidth}
                          min={0}
                          max={16}
                          unit="px"
                          onChange={v => updateConfig({ bgBorderWidth: v })}
                        />
                        <RangeSlider
                          label="Corner radius"
                          value={config.bgRadius}
                          min={0}
                          max={80}
                          unit="px"
                          onChange={v => updateConfig({ bgRadius: v })}
                        />
                        <RangeSlider
                          label="Inner padding"
                          value={config.padding}
                          min={16}
                          max={110}
                          unit="px"
                          onChange={v => updateConfig({ padding: v })}
                        />
                      </div>
                    )}
                  </div>

                  {/* Saved Local Style Templates */}
                  <div className="space-y-2.5 rounded-xl border border-border bg-bg-elevated/35 p-3">
                    <span className="flex items-center gap-1.5 text-xs font-bold text-text-primary">
                      <Bookmark size={13} className="text-brand-red" aria-hidden="true" />
                      My Saved Browser Templates
                    </span>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="Template name (e.g. My SV Shelf Spine)…"
                        value={templateName}
                        onChange={e => setTemplateName(e.target.value)}
                        className="input min-w-0 flex-1 text-xs"
                      />
                      <button
                        type="button"
                        className="btn-secondary whitespace-nowrap px-3 text-xs"
                        onClick={handleSaveTemplate}
                      >
                        Save style
                      </button>
                    </div>
                    {savedTemplates.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {savedTemplates.map(tpl => (
                          <div
                            key={tpl.id}
                            className="inline-flex items-center gap-1 rounded-full border border-border bg-bg-card pl-2.5 pr-1 py-1 text-[11px]"
                          >
                            <button
                              type="button"
                              className="font-semibold text-text-primary hover:text-brand-red"
                              onClick={() => {
                                setConfig(normalizeLogoConfig(tpl.config))
                                toast.success(`Loaded "${tpl.name}"`)
                              }}
                            >
                              {tpl.name}
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete template ${tpl.name}`}
                              className="rounded-full p-0.5 text-text-muted hover:text-brand-red"
                              onClick={() => setSavedTemplates(prev => prev.filter(item => item.id !== tpl.id))}
                            >
                              <Trash2 size={11} aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </section>
        </div>
      </div>
    </PageContainer>
  )
}

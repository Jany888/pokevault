import { useEffect, useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Download,
  FlaskConical,
  History,
  Search,
  Upload,
  X,
} from 'lucide-react'
import toast from 'react-hot-toast'
import {
  getApiErrorMessage,
  getChecklistCatalogue,
  getLatestImageHashLab,
  runImageHashLab,
} from '../api/client'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { resolveCardImageUrl } from '../utils/imageUrl'
import Badge from './ui/Badge'
import Checkbox from './ui/Checkbox'
import LoadingIndicator from './ui/LoadingIndicator'
import Modal from './ui/Modal'
import ScrollableDropdownList from './ui/ScrollableDropdownList'
import WebcamCapture from './WebcamCapture'

const LANGUAGE_LABELS = [
  ['auto', 'Automatic (Data & Sync languages)'],
  ['en', 'English'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['zh-cn', 'Chinese simplified'],
  ['zh-tw', 'Chinese traditional'],
  ['id', 'Indonesian'],
  ['de', 'German'],
  ['fr', 'French'],
  ['es', 'Spanish'],
  ['it', 'Italian'],
  ['pt', 'Portuguese'],
]

function ScoreBar({ label, bits, value }) {
  const pct = Math.max(0, Math.min(100, Number(value) || 0))
  const barColor = pct >= 82 ? 'bg-green' : pct >= 70 ? 'bg-yellow' : 'bg-brand-red'
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-text-secondary">{label} <span className="text-text-muted">({bits}b)</span></span>
        <span className="font-semibold text-text-primary">{pct}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-bg-elevated">
        <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

function ExpectedCardBanner({ expected, minimumMatch }) {
  if (!expected) return null
  const rank = expected.rank
  const score = expected.overall_score ?? 0
  const isTopPass = expected.is_indexed && rank === 1 && score >= minimumMatch
  const isIndexedOther = expected.is_indexed && !isTopPass

  const toneClass = isTopPass
    ? 'border-green/30 bg-green/10'
    : isIndexedOther
      ? 'border-yellow/30 bg-yellow/10'
      : 'border-brand-red/30 bg-brand-red/10'

  const thumb = resolveCardImageUrl(expected)

  return (
    <section
      aria-label="Expected card diagnosis"
      className={`space-y-3 rounded-2xl border p-4 ${toneClass}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          {thumb && (
            <img
              src={thumb}
              alt={expected.name || expected.card_id}
              className="h-16 w-12 shrink-0 rounded-md border border-border bg-bg-elevated object-contain"
            />
          )}
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {isTopPass ? (
                <Badge variant="green"><CheckCircle2 size={12} className="mr-1" /> #1 Match ({score}%)</Badge>
              ) : isIndexedOther ? (
                <Badge variant="yellow">Ranked #{rank} of {expected.total_ranked_cards} ({score}%)</Badge>
              ) : (
                <Badge variant="red"><AlertTriangle size={12} className="mr-1" /> Not indexed</Badge>
              )}
              {expected.lang && <Badge variant="gray">{String(expected.lang).toUpperCase()}</Badge>}
            </div>
            <p className="truncate text-sm font-bold text-text-primary">
              {expected.name || expected.card_id}
              {expected.number ? ` · #${expected.number}` : ''}
            </p>
            <p className="truncate text-xs text-text-secondary">
              {expected.set_name || expected.set_id || 'Unknown set'} · ID: <code className="text-[11px]">{expected.card_id}</code>
            </p>
            {expected.reason && (
              <p className="text-xs font-medium text-brand-red-light">{expected.reason}</p>
            )}
            {expected.is_indexed && (
              <p className="text-xs text-text-secondary">
                Winning view: <span className="font-semibold text-text-primary">{expected.winning_view}</span>
                {' · '}Orientation: <span className="font-semibold text-text-primary">{expected.best_orientation}</span>
                {' · '}Hamming distance: <span className="font-semibold text-text-primary">{expected.total_distance}/{expected.max_bits || 512}</span>
              </p>
            )}
          </div>
        </div>
      </div>

      {expected.is_indexed && (
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <ScoreBar label="Artwork" bits={192} value={expected.artwork_structure} />
          <ScoreBar label="Color layout" bits={128} value={expected.color_layout} />
          <ScoreBar label="Full structure" bits={128} value={expected.full_structure} />
          <ScoreBar label="Center subject" bits={64} value={expected.center_subject} />
        </div>
      )}
    </section>
  )
}

export default function ImageHashLabModal({
  isOpen,
  onClose,
  languages = ['en'],
  initialLanguage = 'auto',
  initialMinimum = 75,
  minPercent = 50,
  maxPercent = 95,
}) {
  const fileInputId = useId()
  const fileInputRef = useRef(null)
  const expectedBoxRef = useRef(null)

  const [photoFile, setPhotoFile] = useState(null)
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState('')
  const [cameraOpen, setCameraOpen] = useState(false)
  const [cropToGuide, setCropToGuide] = useState(true)

  const [language, setLanguage] = useState(initialLanguage || 'auto')
  const [minimum, setMinimum] = useState(String(initialMinimum || 75))
  const [saveLast, setSaveLast] = useState(true)

  const [expectedSearch, setExpectedSearch] = useState('')
  const [expectedCard, setExpectedCard] = useState(null)
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const deferredSearch = useDebouncedValue(expectedSearch.trim(), 250)

  useEffect(() => {
    if (!dropdownOpen) return undefined
    const handlePointerDown = event => {
      if (expectedBoxRef.current && !expectedBoxRef.current.contains(event.target)) {
        setDropdownOpen(false)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [dropdownOpen])

  const [running, setRunning] = useState(false)
  const [loadingLatest, setLoadingLatest] = useState(false)
  const [report, setReport] = useState(null)

  useEffect(() => {
    if (!isOpen) {
      setCameraOpen(false)
      return
    }
    setLanguage(initialLanguage === 'auto' || languages.includes(initialLanguage) ? initialLanguage : 'auto')
    setMinimum(String(initialMinimum || 75))
  }, [isOpen, initialLanguage, initialMinimum, languages])

  useEffect(() => {
    if (!photoFile) {
      setPhotoPreviewUrl('')
      return undefined
    }
    const nextUrl = URL.createObjectURL(photoFile)
    setPhotoPreviewUrl(nextUrl)
    return () => URL.revokeObjectURL(nextUrl)
  }, [photoFile])

  const selectedLanguage = language === 'auto' || languages.includes(language) ? language : 'auto'
  const parsedMin = Number(minimum)
  const validMin = Number.isInteger(parsedMin) && parsedMin >= minPercent && parsedMin <= maxPercent

  const { data: catalogueResults, isFetching: searchingCards } = useQuery({
    queryKey: ['image-hash-lab-card-search', deferredSearch, selectedLanguage],
    queryFn: ({ signal }) => getChecklistCatalogue(
      {
        q: deferredSearch,
        lang: selectedLanguage === 'auto' ? 'all' : selectedLanguage,
        page: 1,
        page_size: 8,
      },
      { signal },
    ),
    enabled: isOpen && !expectedCard && deferredSearch.length >= 2,
    staleTime: 30_000,
  })

  const suggestionCards = catalogueResults?.cards || []

  const handleStageFile = file => {
    if (!file) return
    setPhotoFile(file)
    setCameraOpen(false)
  }

  const handleRunAnalysis = async () => {
    if (!photoFile || !validMin) return
    setRunning(true)
    try {
      const formData = new FormData()
      formData.append('file', photoFile)
      if (expectedCard?.id) {
        formData.append('expected_card_id', expectedCard.id)
      } else if (expectedSearch.trim()) {
        formData.append('expected_card_id', expectedSearch.trim())
      }
      formData.append('language', selectedLanguage)
      formData.append('minimum_match', String(parsedMin))
      formData.append('save_last', saveLast ? 'true' : 'false')
      const nextReport = await runImageHashLab(formData)
      setReport(nextReport)
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Could not run image hash analysis'))
    } finally {
      setRunning(false)
    }
  }

  const handleLoadLatest = async () => {
    setLoadingLatest(true)
    try {
      const data = await getLatestImageHashLab()
      if (!data?.report) {
        toast('No saved lab report found yet')
        return
      }
      setReport(data.report)
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Could not load last lab report'))
    } finally {
      setLoadingLatest(false)
    }
  }

  const handleDownloadJson = () => {
    if (!report) return
    const { previews, ...compactReport } = report
    const payload = {
      ...compactReport,
      has_previews: Boolean(previews),
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `image-hash-lab-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Image Hash Lab"
      size="xl"
    >
      <div className="space-y-5 p-4 sm:p-5">
        <p className="text-xs text-text-secondary">
          Upload or capture a real card photo to inspect contour perspective detection, multi-region hash windows (illustration, center subject, full structure and CIE Lab color layout), and ranked candidate breakdowns.
        </p>

        {/* Photo input & camera controls */}
        <div className="space-y-3 rounded-2xl border border-border bg-bg-elevated/35 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept="image/*"
                className="sr-only"
                aria-label="Upload test photo"
                onChange={event => {
                  const chosen = event.target.files?.[0]
                  if (chosen) handleStageFile(chosen)
                  event.target.value = ''
                }}
              />
              <button
                type="button"
                className="btn-secondary inline-flex items-center gap-1.5 text-xs"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={14} /> Upload photo
              </button>
              <button
                type="button"
                className="btn-secondary inline-flex items-center gap-1.5 text-xs"
                onClick={() => setCameraOpen(current => !current)}
              >
                <Camera size={14} /> {cameraOpen ? 'Close camera' : 'Use camera'}
              </button>
              <button
                type="button"
                className="btn-ghost inline-flex items-center gap-1.5 text-xs"
                disabled={loadingLatest}
                onClick={handleLoadLatest}
              >
                <History size={14} /> {loadingLatest ? 'Loading…' : 'Load last saved run'}
              </button>
            </div>
            {report && (
              <button
                type="button"
                className="btn-secondary inline-flex items-center gap-1.5 text-xs"
                onClick={handleDownloadJson}
              >
                <Download size={14} /> Export JSON report
              </button>
            )}
          </div>

          {cameraOpen && (
            <div className="space-y-2 rounded-xl border border-border bg-bg-card p-3">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                <Checkbox
                  checked={cropToGuide}
                  onChange={event => setCropToGuide(event.target.checked)}
                />
                <span>Crop camera capture to bright card cutout (recommended for highest resolution)</span>
              </label>
              <div className="overflow-hidden rounded-xl border border-border">
                <WebcamCapture
                  cropToGuide={cropToGuide}
                  defaultAutoCapture={false}
                  onCapture={handleStageFile}
                  onExit={() => setCameraOpen(false)}
                />
              </div>
            </div>
          )}

          {photoFile && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-bg-card p-2.5">
              <div className="flex min-w-0 items-center gap-3">
                {photoPreviewUrl && (
                  <img
                    src={photoPreviewUrl}
                    alt="Staged test photo"
                    className="h-14 w-14 shrink-0 rounded-lg border border-border bg-bg-elevated object-cover"
                  />
                )}
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-text-primary">{photoFile.name}</p>
                  <p className="text-[11px] text-text-muted">{Math.max(1, Math.round(photoFile.size / 1024))} KB staged</p>
                </div>
              </div>
              <button
                type="button"
                className="btn-ghost p-1.5 text-text-muted hover:text-text-primary"
                aria-label="Clear staged photo"
                onClick={() => setPhotoFile(null)}
              >
                <X size={16} />
              </button>
            </div>
          )}
        </div>

        {/* Parameters & optional expected card */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div ref={expectedBoxRef} className="relative sm:col-span-2 lg:col-span-1">
            <label className="block text-xs text-text-muted">
              Expected card (optional)
              {expectedCard ? (
                <div className="mt-1 flex items-center justify-between gap-2 rounded-xl border border-border bg-bg-elevated px-2.5 py-1.5 text-xs">
                  <span className="truncate font-medium text-text-primary">
                    {expectedCard.name} {expectedCard.number ? `#${expectedCard.number}` : ''} ({String(expectedCard.lang || 'en').toUpperCase()})
                  </span>
                  <button
                    type="button"
                    aria-label="Clear expected card"
                    className="shrink-0 rounded p-0.5 text-text-muted hover:text-text-primary"
                    onClick={() => {
                      setExpectedCard(null)
                      setExpectedSearch('')
                      setDropdownOpen(false)
                    }}
                  >
                    <X size={14} />
                  </button>
                </div>
              ) : (
                <div className="relative mt-1">
                  <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
                  <input
                    type="search"
                    className="input w-full pl-8 text-xs"
                    placeholder="Search name, #number or paste card ID…"
                    value={expectedSearch}
                    onFocus={() => setDropdownOpen(true)}
                    onKeyDown={event => {
                      if (event.key === 'Escape' && dropdownOpen) {
                        event.stopPropagation()
                        setDropdownOpen(false)
                      }
                    }}
                    onChange={event => {
                      setExpectedSearch(event.target.value)
                      setDropdownOpen(true)
                    }}
                  />
                </div>
              )}
            </label>
            {!expectedCard && dropdownOpen && deferredSearch.length >= 2 && (
              <div className="absolute left-0 right-0 z-30 mt-1 rounded-xl border border-border bg-bg-card p-1 shadow-xl">
                <ScrollableDropdownList role="listbox" ariaLabel="Expected card matches" listClassName="max-h-60">
                  {searchingCards ? (
                    <div className="p-2 text-xs text-text-muted">Searching local catalogue…</div>
                  ) : suggestionCards.length === 0 ? (
                    <div className="p-2 text-xs text-text-muted">No matching catalogue cards (raw ID will be checked if entered).</div>
                  ) : (
                    suggestionCards.map(item => {
                      const thumb = resolveCardImageUrl(item)
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected="false"
                          className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left text-xs hover:bg-bg-elevated"
                          onPointerDown={event => event.preventDefault()}
                          onClick={() => {
                            setExpectedCard(item)
                            setExpectedSearch('')
                            setDropdownOpen(false)
                          }}
                        >
                          {thumb && (
                            <img src={thumb} alt="" className="h-9 w-7 shrink-0 rounded object-contain bg-bg-elevated" />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-semibold text-text-primary">
                              {item.name} {item.number ? `#${item.number}` : ''}
                            </span>
                            <span className="block truncate text-[11px] text-text-secondary">
                              {item.set_ref?.name || item.set_name || item.set_id} · {String(item.lang || 'en').toUpperCase()}
                            </span>
                          </span>
                        </button>
                      )
                    })
                  )}
                </ScrollableDropdownList>
              </div>
            )}
          </div>

          <label className="block text-xs text-text-muted">
            Scan language
            <select
              className="select mt-1 w-full text-xs"
              value={selectedLanguage}
              onChange={event => setLanguage(event.target.value)}
            >
              {LANGUAGE_LABELS.filter(([code]) => code === 'auto' || languages.includes(code)).map(([code, label]) => (
                <option key={code} value={code}>{label}</option>
              ))}
            </select>
          </label>

          <label className="block text-xs text-text-muted">
            Minimum match score (%)
            <input
              type="number"
              className="input mt-1 w-full text-xs"
              min={minPercent}
              max={maxPercent}
              value={minimum}
              onChange={event => setMinimum(event.target.value)}
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
            <Checkbox
              checked={saveLast}
              onChange={event => setSaveLast(event.target.checked)}
            />
            <span>Save latest diagnostic run locally (<code className="text-[11px]">last-lab-run.json</code>)</span>
          </label>

          <button
            type="button"
            className="btn-primary inline-flex items-center gap-2"
            disabled={!photoFile || !validMin || running}
            onClick={handleRunAnalysis}
          >
            <FlaskConical size={16} />
            {running ? 'Analyzing photo…' : 'Run hash analysis'}
          </button>
        </div>

        {running && <LoadingIndicator compact label="Running contour detection and 512-bit hash comparison" />}

        {/* Diagnostic Output */}
        {report && (
          <div className="space-y-4 border-t border-border pt-4" aria-label="Image hash lab results">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={report.detection?.warped ? 'green' : 'yellow'}>
                {report.detection?.warped ? 'Quad warped' : 'Fallback crop'}
              </Badge>
              <Badge variant="blue">Winning view: {report.detection?.winning_view || 'original'}</Badge>
              <Badge variant="teal">
                Indexed: {report.index?.indexed_cards ?? 0}
                {report.index?.total_catalogue_cards ? ` / ${report.index.total_catalogue_cards}` : ''} cards
              </Badge>
              <Badge variant="gray">{report.elapsed_ms ?? 0} ms</Badge>
              {report.input_dimensions && (
                <Badge variant="gray">
                  Input {report.input_dimensions.width}×{report.input_dimensions.height}
                </Badge>
              )}
            </div>

            {(report.index?.indexed_cards ?? 0) === 0 && (
              <p role="alert" className="rounded-xl border border-yellow/30 bg-yellow/10 p-3 text-xs text-yellow">
                No cards are indexed in active scan languages yet. Close this lab and click <b>Build / update hash index</b> so local card artwork can be matched.
              </p>
            )}

            {/* 3-Stage Visual Pipeline Previews */}
            {report.previews && (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-2 rounded-2xl border border-border bg-bg-elevated/35 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-text-primary">1. Input &amp; Detected Quad</h3>
                    <span className="text-[11px] text-text-muted">
                      {report.detection?.quad_corners ? '4 corners' : 'No quad'}
                    </span>
                  </div>
                  {report.previews.overlay_preview && (
                    <img
                      src={report.previews.overlay_preview}
                      alt="Input photo with detected card contour"
                      className="mx-auto max-h-56 w-auto rounded-lg border border-border bg-bg-card object-contain"
                    />
                  )}
                </div>

                <div className="space-y-2 rounded-2xl border border-border bg-bg-elevated/35 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-text-primary">2. Normalized View &amp; Regions</h3>
                    <span className="text-[11px] text-text-muted">{report.detection?.winning_view}</span>
                  </div>
                  {report.previews.warped_preview && (
                    <img
                      src={report.previews.warped_preview}
                      alt="Normalized card view with cyan illustration and amber center windows"
                      className="mx-auto max-h-56 w-auto rounded-lg border border-border bg-bg-card object-contain"
                    />
                  )}
                  <p className="text-[11px] text-text-muted">
                    Cyan: illustration window · Amber: center subject
                  </p>
                </div>

                <div className="space-y-2 rounded-2xl border border-border bg-bg-elevated/35 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-text-primary">3. Illustration Window</h3>
                    <span className="text-[11px] text-text-muted">192 / 512 bits</span>
                  </div>
                  {report.previews.artwork_preview && (
                    <img
                      src={report.previews.artwork_preview}
                      alt="Extracted card illustration crop"
                      className="mx-auto max-h-56 w-auto rounded-lg border border-border bg-bg-card object-contain"
                    />
                  )}
                </div>
              </div>
            )}

            {/* Expected card diagnosis */}
            <ExpectedCardBanner
              expected={report.expected_card}
              minimumMatch={report.index?.minimum_match ?? parsedMin}
            />

            {/* Top ranked candidates */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-text-primary">
                  Top ranked candidates ({report.candidates?.length || 0})
                </h3>
                <span className="text-xs text-text-muted">
                  Threshold: {report.index?.minimum_match ?? parsedMin}% (showing top candidates including below-threshold printings)
                </span>
              </div>

              {!report.candidates?.length ? (
                <p className="rounded-xl border border-border bg-bg-elevated/30 p-4 text-center text-xs text-text-secondary">
                  No indexed candidates available for the selected language scope.
                </p>
              ) : (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {report.candidates.map(candidate => {
                    const thumb = resolveCardImageUrl(candidate)
                    const passes = Boolean(candidate.passes_threshold)
                    const isExpected = report.expected_card?.card_id && candidate.id === report.expected_card.card_id
                    return (
                      <div
                        key={`${candidate.id}-${candidate.rank}`}
                        className={`flex items-start gap-3 rounded-2xl border p-3 ${
                          isExpected
                            ? 'border-green bg-green/5'
                            : passes
                              ? 'border-border bg-bg-card'
                              : 'border-border/60 bg-bg-elevated/25 opacity-80'
                        }`}
                      >
                        <div className="relative shrink-0">
                          {thumb ? (
                            <img
                              src={thumb}
                              alt={candidate.name}
                              className="h-20 w-14 rounded-lg border border-border bg-bg-elevated object-contain"
                            />
                          ) : (
                            <div className="grid h-20 w-14 place-items-center rounded-lg border border-border bg-bg-elevated text-[10px] text-text-muted">
                              No art
                            </div>
                          )}
                          <span className="absolute -left-1.5 -top-1.5 rounded-full border border-border bg-bg-card px-1.5 py-0.5 text-[10px] font-bold text-text-primary">
                            #{candidate.rank}
                          </span>
                        </div>

                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <p className="truncate text-xs font-bold text-text-primary">
                              {candidate.name} {candidate.number ? `#${candidate.number}` : ''}
                            </p>
                            <Badge variant={passes ? 'green' : 'gray'}>
                              {candidate.overall_score ?? candidate.match_score}%
                            </Badge>
                          </div>

                          <p className="truncate text-[11px] text-text-secondary">
                            {candidate.set_name || candidate.set || candidate.set_id}
                            {' · '}
                            {String(candidate.lang || 'en').toUpperCase()}
                            {!passes ? ' · Below threshold' : ''}
                          </p>

                          <div className="flex flex-wrap gap-x-2.5 gap-y-1 text-[11px] text-text-secondary">
                            <span>Art: <b className="text-text-primary">{candidate.artwork_structure}%</b></span>
                            <span>Color: <b className="text-text-primary">{candidate.color_layout}%</b></span>
                            <span>Struct: <b className="text-text-primary">{candidate.full_structure}%</b></span>
                            <span>Center: <b className="text-text-primary">{candidate.center_subject}%</b></span>
                          </div>

                          <p className="truncate text-[10px] text-text-muted">
                            {candidate.winning_view} · {candidate.best_orientation} · dist {candidate.total_distance}/512
                          </p>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

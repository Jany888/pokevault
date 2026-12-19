import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Camera, History, Info, Printer, ScanLine, Trash2, Upload } from 'lucide-react'
import toast from 'react-hot-toast'
import { getApiErrorMessage, getPublicScannerStatus, recognizeCardPublic } from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { isSupportedScannerImage, SCANNER_IMAGE_ACCEPT } from '../utils/scannerImages'
import { TCGDEX_LANGUAGES } from '../utils/tcgdexLanguages'
import WebcamCapture from '../components/WebcamCapture'
import CardDisplay from '../components/card-system/CardDisplay'
import PublicCardDetails from '../components/checklists/PublicCardDetails'
import ScanMatchActions from '../components/scanner/ScanMatchActions'
import ScannerSetHintSelect from '../components/scanner/ScannerSetHintSelect'
import PhotoCropRotateModal from '../components/scanner/PhotoCropRotateModal'
import LoadingIndicator from '../components/ui/LoadingIndicator'

const SESSION_HISTORY_KEY = 'pokevault-scanner-history-v1'
const MAX_HISTORY_ITEMS = 20

const isWebcamSupported = () => (
  typeof window !== 'undefined'
  && window.isSecureContext
  && Boolean(window.navigator?.mediaDevices?.getUserMedia)
)

function loadScanHistory() {
  try {
    const raw = sessionStorage.getItem(SESSION_HISTORY_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveScanHistory(items) {
  try {
    sessionStorage.setItem(SESSION_HISTORY_KEY, JSON.stringify(items.slice(0, MAX_HISTORY_ITEMS)))
  } catch {
    // Ignore private-browsing quota errors.
  }
}

function languageName(code) {
  if (code === 'auto') return 'Automatic (all enabled)'
  return TCGDEX_LANGUAGES.find(item => item.code === code)?.name || String(code || '').toUpperCase()
}

export default function CardScannerPage() {
  const { user } = useAuth()
  const { settings } = useSettings()
  const [webcamSupported] = useState(isWebcamSupported)
  const [mode, setMode] = useState(() => (isWebcamSupported() ? 'camera' : 'upload'))
  const [language, setLanguage] = useState('auto')
  const [setId, setSetId] = useState('')
  const [pendingCropFile, setPendingCropFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [detailCard, setDetailCard] = useState(null)
  const [history, setHistory] = useState(loadScanHistory)
  const [dragActive, setDragActive] = useState(false)
  const fileInputRef = useRef(null)
  const activeRef = useRef(true)
  const requestRef = useRef(null)

  useEffect(() => {
    activeRef.current = true
    return () => {
      activeRef.current = false
      requestRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    saveScanHistory(history)
  }, [history])

  const { data: status, isPending: statusLoading } = useQuery({
    queryKey: ['public-scanner-status'],
    queryFn: getPublicScannerStatus,
    staleTime: 30_000,
  })

  const publicEnabled = status ? status.enabled : settings.public_scanner_enabled !== 'false'
  const availableLanguages = status?.languages || ['en']

  const runScan = useCallback(async file => {
    if (!file || busy) return
    if (!isSupportedScannerImage(file)) {
      toast.error('Please use a JPG, PNG, or WebP card image')
      return
    }
    requestRef.current?.abort()
    const controller = new AbortController()
    requestRef.current = controller
    setBusy(true)
    try {
      const data = await recognizeCardPublic(file, { language, setId, signal: controller.signal })
      if (!activeRef.current || controller.signal.aborted) return
      setSelectedIndex(0)
      setResult(data)
      const top = data?.matches?.[0]
      if (top) {
        setHistory(prev => [
          {
            id: `${top.id}-${Date.now()}`,
            scannedAt: new Date().toISOString(),
            match: top,
          },
          ...prev.filter(item => item.match?.id !== top.id),
        ].slice(0, MAX_HISTORY_ITEMS))
      } else {
        toast('No confident match found — try better lighting or fill the frame')
      }
    } catch (error) {
      if (!activeRef.current || controller.signal.aborted) return
      toast.error(getApiErrorMessage(error, 'Card recognition failed'))
    } finally {
      if (activeRef.current) setBusy(false)
      requestRef.current = null
    }
  }, [busy, language, setId])

  const openPhotoForCrop = useCallback(file => {
    if (!file || busy) return
    if (!isSupportedScannerImage(file)) {
      toast.error('Please use a JPG, PNG, or WebP card image')
      return
    }
    setPendingCropFile(file)
  }, [busy])

  const matches = result?.matches || []
  const selected = matches[selectedIndex] || matches[0] || null

  const openMatchDetails = match => {
    if (!match) return
    setDetailCard({
      ...match,
      id: match.catalogue_card_id || match.id,
      set_ref: match.set_ref || (match.set ? { id: match.set_id || '', name: match.set } : null),
    })
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-4 pb-16 pt-4 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-black tracking-tight text-text-primary sm:text-2xl">
            <ScanLine size={22} className="text-brand-red" aria-hidden="true" />
            Card Scanner
          </h1>
          <p className="mt-1 text-xs text-text-secondary">
            Scan or upload a Pokémon card photo to identify it, check prices and public shop availability, or add it straight to your Shopping Cart or Proxy Generator.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link to="/proxies" className="btn-ghost border border-border px-3 py-1.5 text-xs">
            <Printer size={13} aria-hidden="true" /> Proxy Generator
          </Link>
          {user?.role === 'admin' && (
            <Link to="/settings" className="btn-ghost border border-border px-3 py-1.5 text-xs">
              Scanner settings
            </Link>
          )}
        </div>
      </header>

      {!statusLoading && !publicEnabled ? (
        <section className="rounded-2xl border border-border bg-bg-card p-6 text-center space-y-2">
          <p className="text-sm font-bold text-text-primary">Public card scanner is currently disabled</p>
          <p className="text-xs text-text-secondary">
            The administrator has turned off guest card scanning in Settings → Scanner.
          </p>
        </section>
      ) : (
        <>
          <div className="grid gap-5 lg:grid-cols-12">
            {/* Left column: Camera / Upload controls */}
            <section className="space-y-4 rounded-2xl border border-border bg-bg-card p-4 sm:p-5 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex rounded-xl border border-border bg-bg p-0.5" role="tablist" aria-label="Scanner input mode">
                  {webcamSupported && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === 'camera'}
                      onClick={() => setMode('camera')}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                        mode === 'camera' ? 'bg-brand-red text-white' : 'text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      <Camera size={13} aria-hidden="true" /> Live camera
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'upload'}
                    onClick={() => setMode('upload')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                      mode === 'upload' ? 'bg-brand-red text-white' : 'text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    <Upload size={13} aria-hidden="true" /> Upload photo
                  </button>
                </div>

                {availableLanguages.length > 1 && (
                  <label className="inline-flex items-center gap-2 text-xs text-text-secondary">
                    <span className="shrink-0">Language:</span>
                    <select
                      aria-label="Scan language"
                      className="select w-auto min-w-[9rem] py-1 text-xs"
                      value={language}
                      onChange={event => setLanguage(event.target.value)}
                    >
                      <option value="auto">Automatic</option>
                      {availableLanguages.map(code => (
                        <option key={code} value={code}>{languageName(code)}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <ScannerSetHintSelect value={setId} onChange={setSetId} language={language} />

              {status && status.indexed_cards === 0 && (
                <p role="status" className="rounded-xl border border-yellow/40 bg-yellow/10 p-3 text-xs text-yellow">
                  The local visual card index currently has 0 indexed cards. Ask the administrator to build the Image Hash index in Settings → Scanner.
                </p>
              )}

              {mode === 'camera' && webcamSupported ? (
                <div className="space-y-2.5" style={{ '--camera-chrome-height': '20rem' }}>
                  <p className="text-xs text-text-secondary">
                    Hold one card inside the frame. Visual matching runs locally against the public card catalogue.
                  </p>
                  <WebcamCapture
                    onCapture={runScan}
                    onExit={() => setMode('upload')}
                    paused={busy}
                    cropToGuide
                    persistAutoCaptureKey="public_scanner_auto_capture"
                  />
                </div>
              ) : (
                <div
                  onDragOver={event => { event.preventDefault(); setDragActive(true) }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={event => {
                    event.preventDefault()
                    setDragActive(false)
                    const dropped = event.dataTransfer?.files?.[0]
                    if (dropped) openPhotoForCrop(dropped)
                  }}
                  className={`flex min-h-64 flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${
                    dragActive ? 'border-brand-red bg-brand-red/10' : 'border-border bg-bg-elevated/35'
                  }`}
                >
                  <span className="grid size-12 place-items-center rounded-2xl bg-brand-red/15 text-brand-red">
                    <Upload size={22} aria-hidden="true" />
                  </span>
                  <div className="max-w-sm space-y-1">
                    <p className="text-sm font-bold text-text-primary">Drop a card photo here or choose a file</p>
                    <p className="text-xs text-text-secondary">
                      Supports JPG, PNG, and WebP. You can crop &amp; rotate out glare or busy backgrounds before matching. Photos stay in memory only.
                    </p>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={SCANNER_IMAGE_ACCEPT}
                    className="hidden"
                    aria-label="Upload card photo"
                    onChange={event => {
                      const picked = event.target.files?.[0]
                      event.target.value = ''
                      if (picked) openPhotoForCrop(picked)
                    }}
                  />
                  <button
                    type="button"
                    className="btn-primary text-xs"
                    disabled={busy}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={14} aria-hidden="true" /> {busy ? 'Scanning…' : 'Choose card photo'}
                  </button>
                </div>
              )}

              {busy && <LoadingIndicator compact label="Matching card visually…" />}

              <p className="flex items-center gap-1.5 text-[11px] text-text-muted">
                <Info size={12} aria-hidden="true" className="shrink-0" />
                <span>
                  Powered by local perceptual image matching
                  {status?.indexed_cards ? ` (${status.indexed_cards.toLocaleString('en')} indexed cards)` : ''}.
                  Scanning never changes collection ownership.
                </span>
              </p>
            </section>

            {/* Right column: Current Scan Result */}
            <section aria-label="Scan result" className="space-y-4 rounded-2xl border border-border bg-bg-card p-4 sm:p-5 lg:col-span-5">
              <h2 className="text-sm font-extrabold text-text-primary">Recognized card</h2>

              {!result ? (
                <div className="grid min-h-64 place-items-center rounded-xl border border-dashed border-border bg-bg-elevated/30 p-6 text-center text-xs text-text-muted">
                  Capture a card with your camera or upload a photo to view match details, prices, shop availability, and quick actions.
                </div>
              ) : !selected ? (
                <div className="rounded-xl border border-border bg-bg-elevated/40 p-5 text-center space-y-1.5">
                  <p className="text-sm font-bold text-text-primary">No match found</p>
                  <p className="text-xs text-text-secondary">
                    Try brighter lighting, avoid glare on holofoil, and fill the frame with the card front.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="mx-auto max-w-60 space-y-2.5 text-center">
                    {selected.match_score != null && (
                      <span className="inline-block rounded-full border border-green/40 bg-green/10 px-2.5 py-0.5 text-[11px] font-bold text-green">
                        Visual match: {selected.match_score}%
                      </span>
                    )}
                    <CardDisplay
                      card={selected}
                      image={selected.image || selected.images_small}
                      alt={selected.name}
                      onClick={() => openMatchDetails(selected)}
                    />
                    <ScanMatchActions match={selected} onOpenDetails={openMatchDetails} />
                  </div>

                  {matches.length > 1 && (
                    <div className="space-y-2 border-t border-border pt-3">
                      <p className="text-xs font-semibold text-text-secondary">
                        Other possible matches ({matches.length})
                      </p>
                      <div className="grid max-h-60 grid-cols-2 gap-2 overflow-y-auto pr-0.5 sm:grid-cols-3">
                        {matches.map((match, idx) => (
                          <button
                            key={`${match.id}-${idx}`}
                            type="button"
                            onClick={() => setSelectedIndex(idx)}
                            className={`rounded-xl border p-1.5 text-left transition-colors ${
                              idx === selectedIndex ? 'border-brand-red bg-brand-red/10' : 'border-border bg-bg-elevated/40 hover:bg-bg-elevated'
                            }`}
                          >
                            <CardDisplay card={match} image={match.image || match.images_small} alt={match.name} compact />
                            {match.match_score != null && (
                              <p className="mt-1 text-center text-[10px] font-semibold text-green">{match.match_score}%</p>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>

          {/* Session scan history */}
          {history.length > 0 && (
            <section aria-label="Recent scans" className="space-y-3 rounded-2xl border border-border bg-bg-card p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-text-primary">
                  <History size={15} className="text-blue" aria-hidden="true" />
                  Recent scans this session ({history.length})
                </h2>
                <button
                  type="button"
                  className="btn-ghost px-2.5 py-1 text-xs text-text-muted hover:text-brand-red"
                  onClick={() => setHistory([])}
                >
                  <Trash2 size={12} aria-hidden="true" /> Clear history
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {history.map(item => (
                  <article key={item.id} className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-bg-elevated/40 p-3">
                    <div className="flex items-center gap-2.5">
                      <img
                        src={item.match.image || item.match.images_small}
                        alt={item.match.name}
                        className="h-16 w-12 shrink-0 cursor-pointer rounded bg-bg-card object-contain"
                        onClick={() => openMatchDetails(item.match)}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-bold text-text-primary">{item.match.name}</p>
                        <p className="truncate text-[11px] text-text-muted">
                          {[item.match.set || item.match.set_ref?.name || item.match.set_id, item.match.number ? `#${item.match.number}` : null].filter(Boolean).join(' · ')}
                        </p>
                        {item.match.match_score != null && (
                          <p className="text-[11px] font-semibold text-green">{item.match.match_score}% match</p>
                        )}
                      </div>
                    </div>
                    <ScanMatchActions match={item.match} onOpenDetails={openMatchDetails} compact />
                  </article>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {detailCard && <PublicCardDetails card={detailCard} onClose={() => setDetailCard(null)} />}

      <PhotoCropRotateModal
        isOpen={Boolean(pendingCropFile)}
        file={pendingCropFile}
        onCancel={() => setPendingCropFile(null)}
        onConfirm={croppedFile => {
          setPendingCropFile(null)
          runScan(croppedFile)
        }}
        onUseOriginal={originalFile => {
          setPendingCropFile(null)
          runScan(originalFile)
        }}
      />
    </div>
  )
}

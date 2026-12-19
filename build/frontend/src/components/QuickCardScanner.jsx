import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { recognizeCard, recognizeCardPublic } from '../api/client'
import { useSettings } from '../contexts/SettingsContext'
import WebcamCapture from './WebcamCapture'
import Modal from './ui/Modal'
import CardDisplay from './card-system/CardDisplay'
import LoadingIndicator from './ui/LoadingIndicator'
import PublicCardDetails from './checklists/PublicCardDetails'
import ScanMatchActions from './scanner/ScanMatchActions'

export default function QuickCardScanner({ onExit, onObscuredChange, requestTimeoutSeconds, publicMode = false, language = 'auto', setId = '', onRecognized }) {
  const { t } = useSettings()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [detailCard, setDetailCard] = useState(null)
  const active = useRef(true), request = useRef(null), blocked = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false; request.current?.abort() } }, [])
  useEffect(() => { onObscuredChange?.(Boolean(result || detailCard)); return () => onObscuredChange?.(false) }, [Boolean(result || detailCard), onObscuredChange])
  const capture = useCallback(async file => {
    if (blocked.current || !active.current) return
    blocked.current = true
    setBusy(true)
    const controller = new AbortController()
    request.current = controller
    try {
      const data = publicMode
        ? await recognizeCardPublic(file, { language, setId, signal: controller.signal })
        : await recognizeCard(file, requestTimeoutSeconds, { signal: controller.signal, setId })
      if (active.current && !controller.signal.aborted) {
        setSelectedIndex(0)
        setResult(data)
        onRecognized?.(data)
      }
    } catch (error) {
      if (active.current && !controller.signal.aborted) { blocked.current = false; toast.error(error?.response?.data?.detail || t('scanner.recognitionFailed')) }
    } finally { if (active.current) setBusy(false); request.current = null }
  }, [language, onRecognized, publicMode, requestTimeoutSeconds, setId, t])
  const resume = () => { setResult(null); setDetailCard(null); setSelectedIndex(0); blocked.current = false }
  const matches = result?.matches || []
  const selected = matches[selectedIndex] || matches[0] || null
  return <div className="space-y-3" style={{ '--camera-chrome-height': '22rem' }} data-testid="quick-card-scanner">
    <p className="text-xs text-text-secondary">{t('scanner.quickScanDescription')}</p>
    <WebcamCapture
      onCapture={capture}
      onExit={onExit}
      paused={busy || Boolean(result)}
      cropToGuide
      persistAutoCaptureKey="scanner_auto_capture"
    />
    {busy && <LoadingIndicator compact label={t('scanner.quickRecognizing')} />}
    <Modal isOpen={Boolean(result)} onClose={resume} title={t(selected ? 'scanner.quickResultTitle' : 'scanner.quickNoMatch')} size={matches.length > 1 ? 'lg' : 'md'}>
      <div className="space-y-4 p-4 sm:p-5">
        {selected ? (
          <div className="mx-auto max-w-60 space-y-1.5 text-center">
            {selected.match_score != null && (
              <p className="text-xs font-semibold text-green">
                {selected.match_kind === 'image_hash' ? 'Visual match' : 'Match'}: {selected.match_score}%
              </p>
            )}
            <CardDisplay card={selected} image={selected.image || selected.images_small} alt={selected.name} />
            <ScanMatchActions
              match={selected}
              onOpenDetails={match => setDetailCard({
                ...match,
                id: match.catalogue_card_id || match.id,
                set_ref: match.set_ref || (match.set ? { id: match.set_id || '', name: match.set } : null),
              })}
            />
          </div>
        ) : <p className="text-sm text-text-secondary">{t('scanner.noMatches')}</p>}
        {matches.length > 1 && (
          <section className="space-y-2 border-t border-border pt-3" aria-label={t('scanner.quickOtherMatches')}>
            <p className="text-xs font-semibold text-text-secondary">
              {t('scanner.quickOtherMatches')} ({matches.length}) — choose a card to review
            </p>
            <div className="grid max-h-72 grid-cols-2 gap-3 overflow-y-auto pr-1 sm:grid-cols-3">
              {matches.map((match, index) => {
                const isSelected = index === selectedIndex
                return (
                  <div
                    key={`${match.id}-${index}`}
                    className={`flex flex-col justify-between gap-1.5 rounded-xl border p-2 text-left transition-colors ${isSelected ? 'border-brand-red bg-brand-red/10' : 'border-border bg-bg-card hover:bg-bg-elevated'}`}
                  >
                    <CardDisplay card={match} image={match.image || match.images_small} alt={match.name} compact onClick={() => setSelectedIndex(index)} />
                    {match.match_score != null && (
                      <p className="text-center text-[11px] font-semibold text-green">{match.match_score}% match</p>
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedIndex(index)}
                      aria-pressed={isSelected}
                      className={`w-full rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${isSelected ? 'bg-brand-red text-brand-contrast' : 'bg-bg-elevated text-text-secondary hover:text-text-primary'}`}
                    >
                      {isSelected ? 'Selected' : 'Choose'}
                    </button>
                  </div>
                )
              })}
            </div>
          </section>
        )}
        <button type="button" className="btn-primary w-full" onClick={resume}>{t('scanner.quickContinue')}</button>
      </div>
    </Modal>
    {detailCard && <PublicCardDetails card={detailCard} onClose={() => setDetailCard(null)} />}
  </div>
}

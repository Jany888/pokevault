import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { recognizeCard } from '../api/client'
import { useSettings } from '../contexts/SettingsContext'
import WebcamCapture from './WebcamCapture'
import Modal from './ui/Modal'
import CardDisplay from './card-system/CardDisplay'
import LoadingIndicator from './ui/LoadingIndicator'

export default function QuickCardScanner({ onExit, onObscuredChange, requestTimeoutSeconds }) {
  const { t } = useSettings()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const active = useRef(true), request = useRef(null), blocked = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false; request.current?.abort() } }, [])
  useEffect(() => { onObscuredChange?.(Boolean(result)); return () => onObscuredChange?.(false) }, [Boolean(result), onObscuredChange])
  const capture = useCallback(async file => {
    if (blocked.current || !active.current) return
    blocked.current = true
    setBusy(true)
    const controller = new AbortController()
    request.current = controller
    try {
      const data = await recognizeCard(file, requestTimeoutSeconds, { signal: controller.signal })
      if (active.current && !controller.signal.aborted) setResult(data)
    } catch (error) {
      if (active.current && !controller.signal.aborted) { blocked.current = false; toast.error(error?.response?.data?.detail || t('scanner.recognitionFailed')) }
    } finally { if (active.current) setBusy(false); request.current = null }
  }, [requestTimeoutSeconds, t])
  const resume = () => { setResult(null); blocked.current = false }
  const matches = result?.matches || [], best = matches[0]
  return <div className="space-y-3" style={{ '--camera-chrome-height': '22rem' }} data-testid="quick-card-scanner">
    <p className="text-xs text-text-secondary">{t('scanner.quickScanDescription')}</p>
    <WebcamCapture onCapture={capture} onExit={onExit} paused={busy || Boolean(result)} cropToGuide />
    {busy && <LoadingIndicator compact label={t('scanner.quickRecognizing')} />}
    <Modal isOpen={Boolean(result)} onClose={resume} title={t(best ? 'scanner.quickResultTitle' : 'scanner.quickNoMatch')} size="md">
      <div className="space-y-4 p-4 sm:p-5">
        {best ? <div className="mx-auto max-w-60"><CardDisplay card={best} image={best.image || best.images_small} alt={best.name} /></div> : <p className="text-sm text-text-secondary">{t('scanner.noMatches')}</p>}
        {matches.length > 1 && <details><summary className="cursor-pointer text-xs text-text-secondary">{t('scanner.quickOtherMatches')} ({matches.length - 1})</summary><div className="mt-3 grid grid-cols-2 gap-3">{matches.slice(1).map(match => <CardDisplay key={match.id} card={match} image={match.image || match.images_small} alt={match.name} />)}</div></details>}
        <button type="button" className="btn-primary w-full" onClick={resume}>{t('scanner.quickContinue')}</button>
      </div>
    </Modal>
  </div>
}

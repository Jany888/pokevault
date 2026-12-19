import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Camera, ScanLine, Upload } from 'lucide-react'
import toast from 'react-hot-toast'
import { getApiErrorMessage, getPublicScannerStatus, recognizeCardPublic } from '../../api/client'
import { isSupportedScannerImage, SCANNER_IMAGE_ACCEPT } from '../../utils/scannerImages'
import Modal from '../ui/Modal'
import LoadingIndicator from '../ui/LoadingIndicator'
import CardDisplay from '../card-system/CardDisplay'
import QuickCardScanner from '../QuickCardScanner'
import PublicCardDetails from '../checklists/PublicCardDetails'
import ScanMatchActions from './ScanMatchActions'
import ScannerSetHintSelect from './ScannerSetHintSelect'
import PhotoCropRotateModal from './PhotoCropRotateModal'

const isWebcamSupported = () => (
  typeof window !== 'undefined'
  && window.isSecureContext
  && Boolean(window.navigator?.mediaDevices?.getUserMedia)
)

export default function PublicQuickScannerModal({ isOpen, onClose }) {
  const navigate = useNavigate()
  const [webcamSupported] = useState(isWebcamSupported)
  const [mode, setMode] = useState(() => (isWebcamSupported() ? 'camera' : 'upload'))
  const [setId, setSetId] = useState('')
  const [pendingCropFile, setPendingCropFile] = useState(null)
  const [obscured, setObscured] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uploadResult, setUploadResult] = useState(null)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [detailCard, setDetailCard] = useState(null)
  const fileInputRef = useRef(null)

  const { data: status } = useQuery({
    queryKey: ['public-scanner-status'],
    queryFn: getPublicScannerStatus,
    enabled: isOpen,
    staleTime: 30_000,
  })

  const scanUploadedFile = async file => {
    if (!file) return
    setBusy(true)
    setUploadResult(null)
    try {
      const data = await recognizeCardPublic(file, { language: status?.language || 'auto', setId })
      setSelectedIndex(0)
      setUploadResult(data)
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Could not recognize that card photo'))
    } finally {
      setBusy(false)
    }
  }

  const handleUploadFile = event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!isSupportedScannerImage(file)) {
      toast.error('Please upload a JPG, PNG, or WebP card photo')
      return
    }
    setPendingCropFile(file)
  }

  const matches = uploadResult?.matches || []
  const selected = matches[selectedIndex] || matches[0] || null

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title="Card Scanner"
        size="lg"
        isObscured={obscured || Boolean(detailCard) || Boolean(pendingCropFile)}
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-border bg-bg p-0.5" role="tablist" aria-label="Scanner mode">
              {webcamSupported && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'camera'}
                  onClick={() => setMode('camera')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                    mode === 'camera' ? 'bg-brand-red text-brand-contrast' : 'text-text-secondary hover:text-text-primary'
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
                  mode === 'upload' ? 'bg-brand-red text-brand-contrast' : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                <Upload size={13} aria-hidden="true" /> Upload photo
              </button>
            </div>

            <button
              type="button"
              className="btn-ghost px-2.5 py-1 text-xs"
              onClick={() => { onClose(); navigate('/scanner') }}
            >
              Full scanner page <ArrowRight size={13} aria-hidden="true" />
            </button>
          </div>

          {status && status.indexed_cards === 0 && (
            <p role="status" className="rounded-xl border border-yellow/40 bg-yellow/10 p-3 text-xs text-yellow">
              The local visual card index has not been built yet. Once the administrator builds the image-hash index in Settings → Scanner, card scanning will work immediately.
            </p>
          )}

          <ScannerSetHintSelect value={setId} onChange={setSetId} language={status?.language || 'auto'} compact />

          {mode === 'camera' && webcamSupported ? (
            <QuickCardScanner
              publicMode
              language={status?.language || 'auto'}
              setId={setId}
              onExit={onClose}
              onObscuredChange={setObscured}
            />
          ) : (
            <div className="space-y-4">
              <div className="rounded-2xl border border-dashed border-border bg-bg-elevated/40 p-6 text-center space-y-3">
                <ScanLine size={28} className="mx-auto text-brand-red" aria-hidden="true" />
                <div>
                  <p className="text-sm font-bold text-text-primary">Upload a card photo</p>
                  <p className="mt-1 text-xs text-text-secondary">
                    Matches visually against the local card catalogue — no login required.
                  </p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={SCANNER_IMAGE_ACCEPT}
                  className="hidden"
                  aria-label="Choose card photo to scan"
                  onChange={handleUploadFile}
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

              {busy && <LoadingIndicator compact label="Matching card visually…" />}

              {uploadResult && (
                <div className="space-y-4 rounded-2xl border border-border bg-bg-elevated/40 p-4">
                  {selected ? (
                    <div className="mx-auto max-w-64 space-y-2 text-center">
                      {selected.match_score != null && (
                        <p className="text-xs font-semibold text-green">Visual match: {selected.match_score}%</p>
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
                  ) : (
                    <p className="text-center text-xs text-text-secondary">
                      No confident match found. Try brighter lighting with the full card front visible.
                    </p>
                  )}

                  {matches.length > 1 && (
                    <div className="space-y-2 border-t border-border pt-3">
                      <p className="text-xs font-semibold text-text-secondary">Other possible matches ({matches.length})</p>
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                        {matches.map((match, idx) => (
                          <button
                            key={`${match.id}-${idx}`}
                            type="button"
                            onClick={() => setSelectedIndex(idx)}
                            className={`rounded-xl border p-2 text-left transition-colors ${
                              idx === selectedIndex ? 'border-brand-red bg-brand-red/10' : 'border-border bg-bg-card hover:bg-bg-elevated'
                            }`}
                          >
                            <CardDisplay card={match} image={match.image || match.images_small} alt={match.name} compact />
                            {match.match_score != null && (
                              <p className="mt-1 text-center text-[11px] font-semibold text-green">{match.match_score}%</p>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </Modal>
      {detailCard && <PublicCardDetails card={detailCard} onClose={() => setDetailCard(null)} />}
      <PhotoCropRotateModal
        isOpen={Boolean(pendingCropFile)}
        file={pendingCropFile}
        onCancel={() => setPendingCropFile(null)}
        onConfirm={croppedFile => {
          setPendingCropFile(null)
          scanUploadedFile(croppedFile)
        }}
        onUseOriginal={originalFile => {
          setPendingCropFile(null)
          scanUploadedFile(originalFile)
        }}
      />
    </>
  )
}

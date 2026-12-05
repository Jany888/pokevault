import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { deleteScanDiagnostics } from '../api/client'
import { useSettings } from '../contexts/SettingsContext'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import AiScannerSettingsCard from './AiScannerSettingsCard'

export default function AiScannerSettings({ SettingsCard, SettingsRow, SectionHeader, Toggle }) {
  const { settings, updateSettings, t } = useSettings()
  const confirmDialog = useConfirmDialog()
  const [scanDiagnosticsSaving, setScanDiagnosticsSaving] = useState(false)
  const [scanDiagnosticsDeleting, setScanDiagnosticsDeleting] = useState(false)
  const [geminiFallbackSaving, setGeminiFallbackSaving] = useState(false)
  const scanDiagnosticsEnabled = settings.scan_diagnostics_enabled === 'true'
  const scanDiagnosticsAvailable = settings.scan_diagnostics_available === 'true'
  const scanDiagnosticsDeletionAvailable = settings.scan_diagnostics_deletion_available === 'true'
  const geminiFallbackEnabled = settings.scanner_gemini_fallback === 'true'
  const handleScanDiagnosticsToggle = async (enabled) => {
    setScanDiagnosticsSaving(true)
    try {
      await updateSettings({ scan_diagnostics_enabled: enabled ? 'true' : 'false' })
      toast.success(t('settings.saved'))
    } catch {
      toast.error(t('settings.saveFailed'))
    } finally {
      setScanDiagnosticsSaving(false)
    }
  }

  const handleGeminiFallbackToggle = async (enabled) => {
    setGeminiFallbackSaving(true)
    try {
      await updateSettings({ scanner_gemini_fallback: enabled ? 'true' : 'false' })
      toast.success(t('settings.saved'))
    } catch {
      toast.error(t('settings.saveFailed'))
    } finally {
      setGeminiFallbackSaving(false)
    }
  }

  const handleDeleteScanDiagnostics = async () => {
    const confirmed = await confirmDialog({
      title: t('common.delete'),
      message: t('settings.scanDiagnosticsDeleteConfirm'),
      confirmLabel: t('common.delete'),
      destructive: true,
    })
    if (!confirmed) return
    setScanDiagnosticsDeleting(true)
    try {
      await deleteScanDiagnostics()
      toast.success(t('settings.scanDiagnosticsDeleted'))
    } catch {
      toast.error(t('settings.scanDiagnosticsDeleteFailed'))
    } finally {
      setScanDiagnosticsDeleting(false)
    }
  }


  return <div className="space-y-4">
          {/* AI / Card Scanner */}
          <section className="space-y-1">
            <SectionHeader title={t('settings.sectionAI')} />
            <AiScannerSettingsCard t={t} />
            <SettingsCard>
              <SettingsRow
                label={t('settings.geminiFallback')}
                description={t('settings.geminiFallbackDesc')}
              >
                <Toggle
                  value={geminiFallbackEnabled}
                  label={t('settings.geminiFallback')}
                  onChange={handleGeminiFallbackToggle}
                  disabled={geminiFallbackSaving}
                />
              </SettingsRow>
              <SettingsRow
                label={t('settings.scanDiagnostics')}
                description={scanDiagnosticsAvailable
                  ? t('settings.scanDiagnosticsDesc')
                  : t('settings.scanDiagnosticsUnavailable')}
                last
              >
                <div className="flex items-center gap-2">
                  <Toggle
                    value={scanDiagnosticsEnabled}
                    label={t('settings.scanDiagnostics')}
                    onChange={handleScanDiagnosticsToggle}
                    disabled={!scanDiagnosticsAvailable || scanDiagnosticsSaving}
                  />
                  <button
                    type="button"
                    onClick={handleDeleteScanDiagnostics}
                    disabled={!scanDiagnosticsDeletionAvailable || scanDiagnosticsDeleting}
                    className="btn-ghost flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-brand-red disabled:opacity-50"
                  >
                    <Trash2 size={13} />
                    {scanDiagnosticsDeleting
                      ? t('settings.scanDiagnosticsDeleting')
                      : t('settings.scanDiagnosticsDelete')}
                  </button>
                </div>
              </SettingsRow>
            </SettingsCard>
          </section>

        <section className="rounded-2xl border border-border bg-bg-card p-4 text-xs text-text-secondary"><h2 className="mb-2 text-sm font-bold text-text-primary">How the scanner works</h2><p>Administrator only: configure the provider above, test it, then save. Open Scan cards from Card Search or the shopping cart, photograph a card or upload an image, and start scanning. The AI reads the name, number and language; the downloaded catalogue supplies matching printings, set details and cached prices. The AI does not invent prices.</p><p className="mt-2">Review the language, set and printing in Scan Queue. Add to cart opens the normal variant/RAW/graded and buy-price editor without marking the card owned. Uncertain matches stay available for review. Phone camera access needs HTTPS or localhost; uploading a photo remains available.</p></section>

  </div>
}

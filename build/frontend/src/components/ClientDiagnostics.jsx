import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { logFeatureEvent, setClientDiagnosticsEnabled } from '../api/client'

export default function ClientDiagnostics() {
  const { user } = useAuth(), { settings } = useSettings(), { pathname } = useLocation()
  const enabled = user?.role === 'admin' && settings.debug_mode === 'true'
  useEffect(() => {
    setClientDiagnosticsEnabled(enabled)
    if (!enabled) return
    let failures = 0
    const report = () => { if (failures++ < 20) logFeatureEvent('browser', 'failed') }
    window.addEventListener('error', report); window.addEventListener('unhandledrejection', report)
    return () => { setClientDiagnosticsEnabled(false); window.removeEventListener('error', report); window.removeEventListener('unhandledrejection', report) }
  }, [enabled])
  useEffect(() => { if (enabled) logFeatureEvent('navigation', 'changed') }, [pathname, enabled])
  return null
}

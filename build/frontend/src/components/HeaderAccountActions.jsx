import { LogIn, LogOut, Settings, ShoppingCart, ScanLine } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
const UnifiedCardScanner = lazy(() => import('./UnifiedCardScanner'))
const PublicQuickScannerModal = lazy(() => import('./scanner/PublicQuickScannerModal'))

export default function HeaderAccountActions({ showLabels = false }) {
  const { user, logout } = useAuth()
  const { t, settings } = useSettings()
  const [scannerOpen, setScannerOpen] = useState(false)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const label = t(user ? 'auth.logout' : 'auth.login')
  const adminScannerEnabled = user?.role === 'admin' && settings.scanner_enabled === 'true'
  const publicScannerEnabled = settings.public_scanner_enabled !== 'false'
  const showScannerButton = adminScannerEnabled || publicScannerEnabled
  return <div role="group" className="flex shrink-0 items-center gap-2" aria-label="Account actions">
    <button type="button" className="home-header-button" title="Shopping cart" aria-label="Open shopping cart"
      aria-current={pathname === '/cart' ? 'page' : undefined} onClick={() => navigate('/cart')}><ShoppingCart size={18} aria-hidden="true" /></button>
    {showScannerButton && <button type="button" className="home-header-button" title="Card Scanner" aria-label="Open scanner"
      aria-current={pathname === '/scanner' ? 'page' : undefined} onClick={() => setScannerOpen(true)}><ScanLine size={18} aria-hidden="true" /></button>}
    {scannerOpen && <Suspense fallback={null}>
      {adminScannerEnabled
        ? <UnifiedCardScanner isOpen onClose={() => setScannerOpen(false)} />
        : <PublicQuickScannerModal isOpen onClose={() => setScannerOpen(false)} />}
    </Suspense>}
    {user?.role === 'admin' && <button type="button" className="home-header-button" title={t('nav.settings')} aria-label={t('nav.settings')}
      aria-current={pathname === '/settings' ? 'page' : undefined} onClick={() => navigate('/settings')}><Settings size={18} aria-hidden="true" /></button>}
    <button type="button" className={`home-header-button gap-2 ${showLabels ? 'px-2 sm:px-3' : 'px-2'}`} title={label} aria-label={label} onClick={() => user ? logout() : navigate('/login')}>
      {!showLabels && user?.avatar_id && <img src={`https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/versions/generation-v/black-white/animated/${user.avatar_id}.gif`} alt="" className="h-5 w-5 pixelated" />}
      {user ? <LogOut size={16} aria-hidden="true" /> : <LogIn size={16} aria-hidden="true" />}
      {showLabels && <span className="hidden text-xs font-semibold sm:inline">{label}</span>}
    </button>
  </div>
}

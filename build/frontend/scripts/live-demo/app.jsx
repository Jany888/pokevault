import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'react-hot-toast'
import { Camera, ChevronDown, ExternalLink, RotateCcw, Sparkles } from 'lucide-react'
import { ConfirmDialogProvider } from '../../src/contexts/ConfirmDialogContext'
import ChecklistHome from '../../src/components/checklists/ChecklistHome'
import ChecklistManager from '../../src/components/checklists/ChecklistManager'
import ChecklistPage from '../../src/components/checklists/ChecklistPage'
import CollectionsOverview from '../../src/components/checklists/CollectionsOverview'
import CataloguePicker from '../../src/components/checklists/CataloguePicker'
import BinderPlannerView from '../../src/components/binder-planner/BinderPlannerView'
import UnifiedCardScanner from '../../src/components/UnifiedCardScanner'
import Settings from '../../src/pages/Settings'
import ScanQueue from '../../src/pages/ScanQueue'
import Shops from '../../src/pages/Shops'
import ProxyGeneratorPage from '../../src/pages/ProxyGeneratorPage'
import CardScannerPage from '../../src/pages/CardScannerPage'
import PublicBinderPlannerPage from '../../src/pages/PublicBinderPlannerPage'
import TradeCalculatorPage from '../../src/pages/TradeCalculatorPage'
import BinderLogoGeneratorPage from '../../src/pages/BinderLogoGeneratorPage'
import SavedViews from '../../src/pages/SavedViews'
import ShoppingCart from '../../src/pages/ShoppingCart'
import Pokedex from '../../src/pages/Pokedex'
import Trades from '../../src/pages/Trades'
import { bindDemoQueryClient, demoState, resetDemoData, updateDemoSettings } from '../design-reference/demo-api.mjs'
import { setDemoRole } from '../design-reference/demo-context.mjs'
import { useTheme } from '../../src/hooks/useTheme'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false },
    mutations: { retry: false },
  },
})
bindDemoQueryClient(queryClient)

// Virtual demo camera so visitors can try Quick Card Scanner with no webcam needed.
if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
  try {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 640
        canvas.height = 480
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#181826'
        ctx.fillRect(0, 0, 640, 480)
        ctx.fillStyle = '#f5c842'
        ctx.fillRect(210, 50, 220, 360)
        ctx.fillStyle = '#1f2937'
        ctx.font = 'bold 26px sans-serif'
        ctx.fillText('DEMO CARD', 234, 100)
        for (let y = 150; y < 350; y += 30) ctx.fillRect(230, y, 180, 10)
        return canvas.captureStream(10)
      },
    })
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
      configurable: true,
      value: async () => [],
    })
  } catch {
    // Ignore read-only mediaDevices in restricted environments.
  }
}

const QUICK_LINKS = [
  ['/', 'Home', true],
  ['/collection', 'Collections', true],
  ['/binders', 'Binders', true],
  ['/planner', '3D Planner', true],
  ['/shops', 'Shops', true],
  ['/proxies', 'Proxy Generator', true],
  ['/scanner', 'Card Scanner', true],
  ['/binder-planner', 'Binder Planner', true],
  ['/trade-calculator', 'Trade Calculator', true],
  ['/logo-generator', 'Logo Generator', true],
  ['/views', 'Saved Views', true],
  ['/pokedex', 'Pokédex', true],
  ['/cart', 'Cart', true],
  ['/decks', 'Decks', false],
  ['/trades', 'Trades', false],
  ['/settings', 'Settings', false],
]

class DemoBoundary extends React.Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error) { console.error('Live demo error:', error) }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="mx-auto max-w-xl p-8 text-center">
        <p className="text-sm font-bold text-brand-red">Something went wrong in the demo view.</p>
        <button type="button" className="btn-secondary mt-3 text-xs" onClick={() => { resetDemoData(); this.setState({ failed: false }) }}>
          Reset demo
        </button>
      </div>
    )
  }
}

function DemoBanner({ role, onRoleChange, theme, themes, onThemeChange, onOpenScanner, onReset }) {
  const location = useLocation()
  const [controlsOpen, setControlsOpen] = useState(false)
  return (
    <div className="sticky top-0 z-40 border-b border-border bg-bg-card/95 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-3 py-1.5 sm:px-4 sm:py-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-brand-red/40 bg-brand-red/15 px-2.5 py-0.5 text-[11px] font-bold text-text-primary">
            <Sparkles size={12} className="text-yellow" aria-hidden="true" />
            <span className="sm:hidden">Demo</span>
            <span className="hidden sm:inline">PokeVault Live Demo</span>
          </span>
          <span className="hidden text-[11px] text-text-muted md:inline">
            Offline mock data · changes reset on reload
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-border bg-bg p-0.5" role="group" aria-label="Demo role">
            {['admin', 'guest'].map(mode => (
              <button
                key={mode}
                type="button"
                aria-pressed={role === mode}
                onClick={() => onRoleChange(mode)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  role === mode
                    ? 'bg-brand-red text-brand-contrast'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                {mode === 'admin' ? 'Admin' : 'Guest'}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn-ghost border border-border px-2 py-1 text-[11px] sm:hidden"
            aria-expanded={controlsOpen}
            onClick={() => setControlsOpen(prev => !prev)}
          >
            Controls <ChevronDown size={12} className={`transition-transform ${controlsOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>

          <div className={`${controlsOpen ? 'flex w-full flex-wrap items-center gap-1.5 pt-1' : 'hidden'} sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-1.5 sm:pt-0`}>
            <select
              aria-label="Theme"
              className="select w-auto min-w-[7.5rem] py-1 text-[11px]"
              value={theme}
              onChange={event => onThemeChange(event.target.value)}
            >
              {themes.map(item => (
                <option key={item.id} value={item.id}>{item.emoji ? `${item.emoji} ${item.label}` : item.label}</option>
              ))}
            </select>

            {role === 'admin' && (
              <button type="button" className="btn-ghost px-2 py-1 text-[11px]" onClick={onOpenScanner}>
                <Camera size={12} aria-hidden="true" /> Scanner
              </button>
            )}

            <button type="button" className="btn-ghost px-2 py-1 text-[11px]" onClick={onReset} title="Reset demo mock data">
              <RotateCcw size={12} aria-hidden="true" /> Reset
            </button>

            <a
              href="https://github.com/Jany888/pokevault"
              target="_blank"
              rel="noopener noreferrer"
              className="btn-ghost px-2 py-1 text-[11px]"
            >
              GitHub <ExternalLink size={11} aria-hidden="true" />
            </a>
          </div>
        </div>
      </div>

      <nav aria-label="Demo quick navigation" className="mx-auto flex max-w-7xl items-center gap-1 overflow-x-auto border-t border-border/60 px-3 py-1.5 sm:px-4">
        {QUICK_LINKS.filter(([, , guestOk]) => role === 'admin' || guestOk).map(([path, label]) => {
          const active = path === '/' ? location.pathname === '/' : location.pathname.startsWith(path)
          return (
            <Link
              key={path}
              to={path}
              className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                active
                  ? 'bg-bg-elevated text-text-primary ring-1 ring-border'
                  : 'text-text-secondary hover:bg-bg-elevated/60 hover:text-text-primary'
              }`}
            >
              {label}
            </Link>
          )
        })}
      </nav>
    </div>
  )
}

function LiveDemoShell() {
  const [role, setRole] = useState('admin')
  const { theme, setTheme, themes } = useTheme()
  const [scannerOpen, setScannerOpen] = useState(false)
  const [resetCounter, setResetCounter] = useState(0)

  useEffect(() => {
    demoState.settings.theme = theme
  }, [theme])

  const handleRoleChange = nextRole => {
    setDemoRole(nextRole)
    setRole(nextRole)
    if (nextRole !== 'admin') setScannerOpen(false)
    queryClient.invalidateQueries()
  }

  const handleThemeChange = nextTheme => {
    setTheme(nextTheme)
    updateDemoSettings({ theme: nextTheme })
  }

  const handleOpenScanner = () => {
    updateDemoSettings({ scanner_enabled: 'true' })
    setScannerOpen(true)
  }

  const handleReset = () => {
    resetDemoData()
    setResetCounter(c => c + 1)
    queryClient.invalidateQueries()
  }

  const adminOnly = element => (
    role === 'admin'
      ? element
      : (
        <div className="mx-auto max-w-lg p-8 text-center">
          <div className="rounded-2xl border border-border bg-bg-card p-6 space-y-3">
            <h2 className="text-base font-bold text-text-primary">Admin view required</h2>
            <p className="text-xs text-text-secondary">
              This page is hidden from public guests. Switch the demo role to <strong>Admin</strong> in the top bar to explore it.
            </p>
            <div className="flex justify-center gap-2">
              <button type="button" className="btn-primary text-xs" onClick={() => handleRoleChange('admin')}>
                Switch to Admin
              </button>
              <Link to="/" className="btn-secondary text-xs">Back to Home</Link>
            </div>
          </div>
        </div>
      )
  )

  return (
    <div className="min-h-dvh bg-bg text-text-primary">
      <DemoBanner
        role={role}
        onRoleChange={handleRoleChange}
        theme={theme}
        themes={themes}
        onThemeChange={handleThemeChange}
        onOpenScanner={handleOpenScanner}
        onReset={handleReset}
      />

      <main key={`${role}-${resetCounter}`} className="mx-auto max-w-7xl px-3 py-4 sm:px-6 sm:py-6">
        <Routes>
          <Route path="/" element={<ChecklistHome />} />
          <Route path="/collection" element={<CollectionsOverview />} />
          <Route path="/collection/:setId" element={<ChecklistPage />} />
          <Route path="/binders" element={<ChecklistManager kind="binder" />} />
          <Route path="/binders/:binderId" element={<ChecklistPage />} />
          <Route path="/decks" element={adminOnly(<ChecklistManager kind="deck" />)} />
          <Route path="/decks/:deckId" element={adminOnly(<ChecklistPage />)} />
          <Route path="/graded" element={<ChecklistManager kind="graded" />} />
          <Route path="/custom-entries" element={adminOnly(<ChecklistManager kind="custom" />)} />
          <Route path="/shops" element={<Shops />} />
          <Route path="/shops/:shopId" element={<Shops />} />
          <Route path="/proxies" element={<ProxyGeneratorPage />} />
          <Route path="/scanner" element={<CardScannerPage />} />
          <Route path="/binder-planner" element={<PublicBinderPlannerPage />} />
          <Route path="/trade-calculator" element={<TradeCalculatorPage />} />
          <Route path="/logo-generator" element={<BinderLogoGeneratorPage />} />
          <Route path="/views" element={<SavedViews />} />
          <Route path="/views/:viewId" element={<SavedViews />} />
          <Route path="/cart" element={<ShoppingCart />} />
          <Route path="/search" element={<CataloguePicker embedded />} />
          <Route path="/pokedex" element={<Pokedex />} />
          <Route path="/trades" element={adminOnly(<Trades />)} />
          <Route path="/settings" element={adminOnly(<Settings />)} />
          <Route path="/scans" element={adminOnly(<ScanQueue />)} />
          <Route path="/scans/:jobId" element={adminOnly(<ScanQueue />)} />
          <Route path="/planner" element={<BinderPlannerView sourceKind="binder" sourceId="1" defaultTitle="Demo Showcase Binder" />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>

      {scannerOpen && role === 'admin' && (
        <UnifiedCardScanner isOpen onClose={() => setScannerOpen(false)} />
      )}

      <Toaster
        position="top-center"
        toastOptions={{ style: { background: '#1a1a2e', color: '#fff', border: '1px solid #2a2a4a' } }}
      />
    </div>
  )
}

createRoot(document.getElementById('root')).render(
  <DemoBoundary>
    <QueryClientProvider client={queryClient}>
      <ConfirmDialogProvider>
        <HashRouter>
          <LiveDemoShell />
        </HashRouter>
      </ConfirmDialogProvider>
    </QueryClientProvider>
  </DemoBoundary>,
)

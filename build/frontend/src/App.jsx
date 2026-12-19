import { BrowserRouter, Navigate, Outlet, Route, Routes, useParams } from 'react-router-dom'
import { Suspense, lazy, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import PokeBallLoader from './components/PokeBallLoader'
import AuthStartupScreen from './components/AuthStartupScreen'
import { SettingsProvider } from './contexts/SettingsContext'
import { AuthProvider, useAuth } from './contexts/AuthContext'
import { forceChangePassword, getApiErrorMessage } from './api/client'
import Layout from './components/Layout'
import { useSettings } from './contexts/SettingsContext'
import { ConfirmDialogProvider } from './contexts/ConfirmDialogContext'
import { PokedexAccess } from './components/PokedexVisibility'

const HomeScreen = lazy(() => import('./components/checklists/ChecklistHome'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const CardSearch = lazy(() => import('./components/checklists/CataloguePicker'))
const Collection = lazy(() => import('./components/checklists/CollectionsOverview'))
const ChecklistPage = lazy(() => import('./components/checklists/ChecklistPage'))
const ChecklistManager = lazy(() => import('./components/checklists/ChecklistManager'))
const GradedCollectionPage = lazy(() => import('./components/checklists/GradedCollectionPage'))
const Pokedex = lazy(() => import('./pages/Pokedex'))
const PokedexSpecies = lazy(() => import('./pages/PokedexSpecies'))
const Wishlist = lazy(() => import('./pages/Wishlist'))
const Products = lazy(() => import('./pages/Products'))
const Trades = lazy(() => import('./pages/Trades'))
const Settings = lazy(() => import('./pages/Settings'))
const CardMigration = lazy(() => import('./pages/CardMigration'))
const ScanQueue = lazy(() => import('./pages/ScanQueue'))
const Login = lazy(() => import('./pages/Login'))
const AdminSetup = lazy(() => import('./pages/AdminSetup'))
const FetchLogs = lazy(() => import('./pages/FetchLogs'))
const ShoppingCart = lazy(() => import('./pages/ShoppingCart'))
const SavedViews = lazy(() => import('./pages/SavedViews'))
const Shops = lazy(() => import('./pages/Shops'))
const ProxyGeneratorPage = lazy(() => import('./pages/ProxyGeneratorPage'))
const CardScannerPage = lazy(() => import('./pages/CardScannerPage'))
const PublicBinderPlannerPage = lazy(() => import('./pages/PublicBinderPlannerPage'))
const TradeCalculatorPage = lazy(() => import('./pages/TradeCalculatorPage'))
const BinderLogoGeneratorPage = lazy(() => import('./pages/BinderLogoGeneratorPage'))

function LegacyDeckBuildRedirect() {
  const { deckId } = useParams()
  return <Navigate to={`/decks/${deckId}`} replace />
}

function SetCollectionRedirect() {
  const { setId } = useParams()
  return <Navigate to={`/collection/${encodeURIComponent(setId)}`} replace />
}
const CardSystemGallery = import.meta.env.DEV
  ? lazy(() => import('./components/card-system/CardSystemGallery'))
  : null

function RouteLoader() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-bg-primary">
      <PokeBallLoader size={48} />
    </div>
  )
}

function ForcePasswordChangeScreen() {
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const { updateCurrentUser } = useAuth()
  const { t } = useSettings()

  const forceChangeMutation = useMutation({
    mutationFn: () => forceChangePassword(newPassword, confirmPassword),
    onSuccess: () => {
      updateCurrentUser({ must_change_password: false })
      setNewPassword('')
      setConfirmPassword('')
    },
  })

  const passwordsMatch = newPassword === confirmPassword
  const canSubmit = newPassword.length >= 12 && new TextEncoder().encode(newPassword).length <= 72 && confirmPassword && passwordsMatch && !forceChangeMutation.isPending

  const handleSubmit = (event) => {
    event.preventDefault()
    if (!canSubmit) return
    forceChangeMutation.mutate()
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-bg-primary px-4">
      <form onSubmit={handleSubmit} className="w-full max-w-md rounded-2xl border border-border bg-bg-secondary p-6 shadow-xl space-y-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold text-text-primary">{t('settings.users.changePassword')}</h1>
          <p className="text-sm text-text-muted">{t('settings.users.forcePasswordChange')}</p>
        </div>
        <div>
          <label htmlFor="required-new-password" className="text-xs text-text-secondary mb-1 block">{t('settings.users.newPassword')}</label>
          <input
            id="required-new-password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            className="input w-full"
            required
          />
        </div>
        <div>
          <label htmlFor="required-confirm-password" className="text-xs text-text-secondary mb-1 block">{t('settings.users.confirmPassword')}</label>
          <input
            id="required-confirm-password"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            className="input w-full"
            required
          />
        </div>
        {!passwordsMatch && confirmPassword && (
          <p role="alert" className="text-sm text-brand-red">{t('settings.users.passwordsDoNotMatch')}</p>
        )}
        {forceChangeMutation.isError && (
          <p role="alert" className="text-sm text-brand-red">
            {getApiErrorMessage(forceChangeMutation.error, t('common.error'))}
          </p>
        )}
        <button type="submit" disabled={!canSubmit} className="btn-primary w-full">
          {t('settings.users.changePassword')}
        </button>
      </form>
    </div>
  )
}

function lazyRoute(element) {
  return <Suspense fallback={<RouteLoader />}>{element}</Suspense>
}

function AdminRoutes() {
  const { user } = useAuth()
  return user?.role === 'admin' ? <Outlet /> : <Navigate to="/login" replace />
}

function ApplicationRoutes() {
  const { user, loading, connectionError, retryConnection, setupRequired } = useAuth()

  if (loading) {
    return <AuthStartupScreen connectionError={connectionError} onRetry={retryConnection} />
  }

  if (setupRequired) return <Navigate to="/setup" replace />

  if (user?.must_change_password) {
    return <ForcePasswordChangeScreen />
  }

  return (
    <Routes>
      <Route path="/" element={<Layout />}>
        <Route index element={lazyRoute(<HomeScreen />)} />
        <Route path="collection" element={lazyRoute(<Collection />)} />
        <Route path="collection/:setId" element={lazyRoute(<ChecklistPage />)} />
        <Route path="binders" element={lazyRoute(<ChecklistManager kind="binder" />)} />
        <Route path="binders/:binderId" element={lazyRoute(<ChecklistPage />)} />
        <Route path="graded" element={lazyRoute(<ChecklistManager kind="graded" />)} />
        <Route path="graded/:listId" element={lazyRoute(<GradedCollectionPage />)} />
        <Route path="cart" element={lazyRoute(<ShoppingCart />)} />
        <Route path="cart/share/:token" element={lazyRoute(<ShoppingCart />)} />
        <Route path="views" element={lazyRoute(<SavedViews />)} />
        <Route path="views/:viewId" element={lazyRoute(<SavedViews />)} />
        <Route path="views/share/:token" element={lazyRoute(<SavedViews />)} />
        <Route path="shops" element={lazyRoute(<Shops />)} />
        <Route path="shops/:shopId" element={lazyRoute(<Shops />)} />
        <Route path="proxies" element={lazyRoute(<ProxyGeneratorPage />)} />
        <Route path="scanner" element={lazyRoute(<CardScannerPage />)} />
        <Route path="binder-planner" element={lazyRoute(<PublicBinderPlannerPage />)} />
        <Route path="trade-calculator" element={lazyRoute(<TradeCalculatorPage />)} />
        <Route path="logo-generator" element={lazyRoute(<BinderLogoGeneratorPage />)} />
        <Route path="search" element={lazyRoute(<CardSearch embedded />)} />
        <Route element={<PokedexAccess />}>
          <Route path="pokedex" element={lazyRoute(<Pokedex />)} />
          <Route path="pokedex/:dexId" element={lazyRoute(<PokedexSpecies />)} />
        </Route>
        <Route element={<AdminRoutes />}>
        {import.meta.env.DEV && <Route path="__card-system" element={lazyRoute(<CardSystemGallery />)} />}
        <Route path="dashboard" element={lazyRoute(<Dashboard />)} />
        <Route path="sets" element={<Navigate to="/collection" replace />} />
        <Route path="sets/:setId" element={<SetCollectionRedirect />} />
        <Route path="wishlist" element={lazyRoute(<Wishlist />)} />
        <Route path="decks" element={lazyRoute(<ChecklistManager kind="deck" />)} />
        <Route path="decks/inventory" element={<Navigate to="/decks" replace />} />
        <Route path="decks/compare" element={<Navigate to="/decks" replace />} />
        <Route path="decks/:deckId" element={lazyRoute(<ChecklistPage />)} />
        <Route path="custom-entries" element={lazyRoute(<ChecklistManager kind="custom" />)} />
        <Route path="decks/:deckId/build" element={<LegacyDeckBuildRedirect />} />
        <Route path="analytics/*" element={<Navigate to="/" replace />} />
        <Route path="products" element={lazyRoute(<Products />)} />
        <Route path="trades" element={lazyRoute(<Trades />)} />
        <Route path="settings" element={lazyRoute(<Settings />)} />
        <Route path="fetch-logs" element={lazyRoute(<FetchLogs />)} />
        <Route path="migration" element={lazyRoute(<CardMigration />)} />
        <Route path="scans" element={lazyRoute(<ScanQueue />)} />
        <Route path="scans/:jobId" element={lazyRoute(<ScanQueue />)} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <SettingsProvider>
        <ConfirmDialogProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={lazyRoute(<Login />)} />
              <Route path="/setup" element={lazyRoute(<AdminSetup />)} />
              <Route path="/*" element={<ApplicationRoutes />} />
            </Routes>
          </BrowserRouter>
        </ConfirmDialogProvider>
      </SettingsProvider>
    </AuthProvider>
  )
}

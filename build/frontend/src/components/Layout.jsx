import { Outlet, useLocation } from 'react-router-dom'
import AppNav from './AppNav'
import PriceHistoryHost from './PriceHistoryHost'
import FloatingPageControls from './FloatingPageControls'
import ClientDiagnostics from './ClientDiagnostics'
import { ShoppingCartProvider } from '../contexts/ShoppingCartContext'
import { useReleaseManualHistoryScrollRestoration } from '../hooks/useListScrollRestoration'

export default function Layout() {
  const location = useLocation()
  const isHome = location.pathname === '/'
  useReleaseManualHistoryScrollRestoration()

  return (
    <ShoppingCartProvider><div className="min-h-dvh flex flex-col bg-bg overflow-x-hidden">
      {!isHome && <AppNav />}
      <main className={`flex-1 ${!isHome ? 'w-full px-6 pb-32 sm:px-8 lg:px-10 xl:px-12' : 'pb-16'}`}>
        <Outlet />
      </main>
      <PriceHistoryHost />
      <ClientDiagnostics />
      <FloatingPageControls />
    </div></ShoppingCartProvider>
  )
}

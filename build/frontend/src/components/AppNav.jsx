import { useRef } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import HeaderAccountActions from './HeaderAccountActions'
import PokeBallIcon from './ui/PokeBallIcon'
import { useSettings } from '../contexts/SettingsContext'

const PAGE_TITLE_KEYS = {
  '/collection': 'nav.collection',
  '/pokedex':    'nav.pokedex',
  '/search':     'nav.cardSearch',
  '/sets':       'nav.sets',
  '/binders':    'nav.binders',
  '/decks':      'nav.decks',
  '/graded':     'nav.gradedCollection',
  '/custom-entries': 'nav.customEntries',
  '/wishlist':   'nav.wishlist',
  '/products':   'nav.products',
  '/trades':     'nav.trades',
  '/settings':   'nav.settings',
  '/fetch-logs': 'nav.fetchLogs',
  '/migration':  'migration.title',
  '/scans':      'scanner.queueTitle',
  '/dashboard':  'nav.dashboard',
}

export default function AppNav() {
  const navigate = useNavigate()
  const location = useLocation()
  const { t } = useSettings()
  const homeButtonAnimations = useRef([])

  const handleHomePointerEnter = (event) => {
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const reversingAnimations = homeButtonAnimations.current.filter(
      (animation) => animation.playState === 'running' && animation.playbackRate < 0,
    )
    if (reversingAnimations.length === homeButtonAnimations.current.length && reversingAnimations.length > 0) {
      reversingAnimations.forEach((animation) => animation.reverse())
      return
    }

    homeButtonAnimations.current.forEach((animation) => animation.cancel())
    const timing = { duration: 360, fill: 'both' }
    const animations = [
      event.currentTarget.animate(
        [{ rotate: '0deg' }, { rotate: '360deg' }],
        { ...timing, easing: 'linear' },
      ),
      event.currentTarget.animate(
        [{ scale: 1 }, { scale: 1.08 }, { scale: 1 }],
        { ...timing, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
      ),
    ]
    animations.forEach((animation) => {
      animation.onfinish = () => {
        if (animation.playbackRate < 0) animation.cancel()
      }
    })
    homeButtonAnimations.current = animations
  }

  const handleHomePointerLeave = () => {
    homeButtonAnimations.current.forEach((animation) => {
      if (animation.playState === 'running' && animation.playbackRate > 0) animation.reverse()
      else if (animation.playState === 'finished') animation.cancel()
    })
  }

  if (location.pathname === '/') return null

  const titleKey = Object.entries(PAGE_TITLE_KEYS).find(
    ([path]) => location.pathname.startsWith(path)
  )?.[1]
  const title = location.pathname.startsWith('/cart') ? 'Shopping cart' : location.pathname.startsWith('/views') ? 'Saved views' : location.pathname.startsWith('/shops') ? 'Shops' : location.pathname.startsWith('/proxies') ? 'Proxy Generator' : location.pathname.startsWith('/scanner') ? 'Card Scanner' : location.pathname.startsWith('/binder-planner') ? 'Binder / Page Planner' : location.pathname.startsWith('/trade-calculator') ? 'Trade Value Calculator' : location.pathname.startsWith('/logo-generator') ? 'Binder Logo Generator' : titleKey ? t(titleKey) : ''

  return (
    <>
      {/* Page title — subtle top strip with logout */}
      {title && (
        <div className="sticky top-0 z-40 px-4 pt-5 pb-3 flex items-center justify-between"
          style={{ background: 'linear-gradient(to bottom, rgba(6,8,15,0.98) 70%, transparent)' }}>
          <div className="w-8" />
          <p className="text-[11px] font-black uppercase tracking-[0.2em] text-text-muted text-center truncate flex-1 min-w-0">
            {title}
          </p>
          <HeaderAccountActions />
        </div>
      )}

      {/* Floating Pokeball home button — bottom left */}
      <button
        onClick={() => navigate('/')}
        onPointerEnter={handleHomePointerEnter}
        onPointerLeave={handleHomePointerLeave}
        onPointerCancel={handleHomePointerLeave}
        aria-label={t('home.navigation')}
        className="pokeball-home-button fixed bottom-6 left-4 z-40 w-12 h-12 rounded-full flex items-center justify-center
          transition-transform duration-200 active:scale-90"
        style={{
          boxShadow: '0 4px 20px rgba(0,0,0,0.5), 0 0 0 2px rgba(0,0,0,0.8), 0 0 16px rgba(227,0,11,0.3)',
        }}
      >
        <PokeBallIcon className="h-full w-full" />
      </button>
    </>
  )
}

import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowUp } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useSettings } from '../contexts/SettingsContext'
import { enableManualHistoryScrollRestoration, getDetailBackDelta } from '../hooks/useListScrollRestoration'

export function pageBackFallback(pathname, search = '') {
  if (pathname.startsWith('/cart/share/')) return '/cart'
  const segments = pathname.split('/').filter(Boolean)
  if (segments.length < 2) return '/'
  const parent = '/' + segments.slice(0, -1).join('/')
  const language = new URLSearchParams(search).get('lang')
  return language && ['/pokedex', '/collection'].includes(parent) ? `${parent}?lang=${encodeURIComponent(language)}` : parent
}

export default function FloatingPageControls() {
  const location = useLocation()
  const navigate = useNavigate()
  const { t } = useSettings()
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 280)
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => { window.removeEventListener('scroll', update); window.removeEventListener('resize', update) }
  }, [location.key])
  if (!scrolled) return null
  const goBack = () => {
    if (location.state?.fromList) {
      const delta = getDetailBackDelta(location.state, location.state.fromList)
      if (delta !== null) {
        enableManualHistoryScrollRestoration()
        navigate(delta)
        return
      }
    }
    if (window.history.state?.idx > 0) navigate(-1)
    else navigate(pageBackFallback(location.pathname, location.search))
  }
  const goToTop = () => {
    window.scrollTo({ top: 0, left: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    const heading = document.querySelector('main h1')
    if (heading) {
      const hadTabIndex = heading.hasAttribute('tabindex')
      if (!hadTabIndex) heading.setAttribute('tabindex', '-1')
      heading.focus({ preventScroll: true })
      if (!hadTabIndex) heading.addEventListener('blur', () => heading.removeAttribute('tabindex'), { once: true })
    }
  }
  return <nav className="floating-page-controls" aria-label={t('common.pageNavigation')}>
    {location.pathname !== '/' && <button type="button" className="floating-page-button" aria-label={t('common.floatingBack')} title={t('common.back')} onClick={goBack}><ArrowLeft size={20} aria-hidden="true" /></button>}
    <button type="button" className="floating-page-button" aria-label={t('common.backToTop')} title={t('common.backToTop')} onClick={goToTop}><ArrowUp size={20} aria-hidden="true" /></button>
  </nav>
}

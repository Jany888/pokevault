import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Award, Bookmark, ArrowRight, ArrowRightLeft, BookOpen, Eye, FileText, Layers3, Library, ListOrdered, Printer, ScanLine, Search, ShoppingCart, Sparkles, Star, Store, Tags } from 'lucide-react'
import { getChecklistSummary, getShops } from '../../api/client'
import { useAuth } from '../../contexts/AuthContext'
import { useSettings } from '../../contexts/SettingsContext'
import SyncStatus from '../SyncStatus'
import PriceValue from '../PriceValue'
import HomeContacts from '../HomeContacts'
import HeaderAccountActions from '../HeaderAccountActions'
import { PokedexVisibilityButton, usePokedexVisibility } from '../PokedexVisibility'

const NAVIGATION = [
  { path: '/collection', label: 'Collections', description: 'Every set, every printing', icon: Library, tone: '#4fc3f7', value: 'collections_value' },
  { path: '/binders', label: 'Binders', description: 'Your cards, your way', icon: BookOpen, tone: '#f5c842', value: 'binders_value' },
  { path: '/decks', label: 'Decks', description: 'Build your next lineup', icon: Layers3, tone: '#86cf8b', value: 'decks_value' },
  { path: '/graded', label: 'Graded Collection', description: 'Your slabs, grades, and values', icon: Award, tone: '#e4ba69', value: 'graded_value' },
  { path: '/views', label: 'Saved views', description: 'Live filters, shareable lists', icon: Bookmark, tone: '#ffb66e' },
  { path: '/cart', label: 'Shopping cart', description: 'Plan a purchase and share your list', icon: ShoppingCart, tone: '#8bcbcf' },
  { path: '/search', label: 'Card Search', description: 'Find your next addition', icon: Search, tone: '#ce93d8' },
  { path: '/custom-entries', label: 'Custom Entries', description: 'The details that make it yours', icon: Tags, tone: '#ffb66e' },
  { path: '/pokedex', label: 'Pokedex', description: 'A place for every Pokemon', icon: ListOrdered, tone: '#f48fb1', value: 'pokedex_value' },
  { path: '/trades', label: 'Trades', description: 'Make room for something new', icon: ArrowRightLeft, tone: '#70d6cb' },
]

const TOOLS_NAVIGATION = [
  { path: '/shops', label: 'Shops', description: 'Track Cardmarket seller offers and availability', icon: Store, tone: '#22c55e', publicOnlyIfPublishedShops: true, settingKey: 'public_shops_enabled' },
  { path: '/proxies', label: 'Proxy Generator', description: 'Build printable proxy PDFs, filter and exclude cards', icon: Printer, tone: '#38bdf8', settingKey: 'public_proxies_enabled' },
  { path: '/scanner', label: 'Card Scanner', description: 'Scan a card with camera or photo for prices, shops & proxies', icon: ScanLine, tone: '#f87171', settingKey: 'public_scanner_enabled' },
  { path: '/binder-planner', label: 'Binder / Page Planner', description: 'Plan 3D & 2D binder pages locally with export & import', icon: BookOpen, tone: '#a78bfa', settingKey: 'public_binder_planner_enabled' },
  { path: '/trade-calculator', label: 'Trade Value Calculator', description: 'Compare trades, conditions, vendor % & share via QR', icon: ArrowRightLeft, tone: '#f59e0b', settingKey: 'public_trade_calculator_enabled' },
  { path: '/logo-generator', label: 'Binder Logo Generator', description: 'Design cover emblems & exact-mm printable spine labels', icon: Sparkles, tone: '#f472b6', settingKey: 'public_logo_generator_enabled' },
]

export default function ChecklistHome() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const visibility = usePokedexVisibility()
  const { formatCataloguePrice, pricePrimaryField, settings, currency } = useSettings()
  const { data, isLoading, isError } = useQuery({
    queryKey: ['checklists', 'home', Boolean(user), pricePrimaryField, currency, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: () => getChecklistSummary({ price_field: pricePrimaryField }),
    refetchInterval: 30000,
  })
  const { data: shopsData } = useQuery({
    queryKey: ['shops', 'home-visibility', Boolean(user)],
    queryFn: () => getShops(),
    enabled: !user,
    retry: false,
  })
  const values = isError ? null : data
  const trainerName = user ? settings.trainer_name?.trim() || 'Trainer' : 'Trainer'
  const navigation = user ? NAVIGATION : NAVIGATION.filter(item => ['/collection', '/binders', '/graded', '/cart', '/search', '/views'].includes(item.path) || item.path === '/pokedex' && visibility.data?.is_public)
  const hasPublishedShops = (shopsData?.shops || []).length > 0
  const toolsNavigation = user
    ? TOOLS_NAVIGATION
    : TOOLS_NAVIGATION.filter(item => (!item.publicOnlyIfPublishedShops || hasPublishedShops) && (!item.settingKey || settings[item.settingKey] !== 'false'))
  const breakdown = navigation.filter(item => item.value)
  const money = value => isLoading ? '…' : isError ? '—' : formatCataloguePrice(value || 0, values?.currency)
  const count = value => isLoading || isError ? '—' : Number(value || 0).toLocaleString('en')

  return <div className="home-dashboard mx-auto min-h-dvh w-full max-w-6xl px-4 pb-12 pt-5 sm:px-6 sm:pt-7">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <span className="home-brand-mark grid size-11 shrink-0 place-items-center rounded-2xl"><img src="/pokeball.svg" alt="" className="size-7" /></span>
        <div><p className="text-base font-black tracking-tight text-text-primary sm:text-lg">PokeVault</p><p className="text-[11px] text-text-secondary">A home for your collection</p></div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {user && <>
          <SyncStatus />
          <button type="button" className="home-header-button" title="Fetch Logs" aria-label="Fetch Logs" onClick={() => navigate('/fetch-logs')}><FileText size={17} aria-hidden="true" /></button>
        </>}
        <HeaderAccountActions showLabels />
      </div>
    </header>

    <section aria-label="Portfolio overview" className="home-hero relative mt-7 overflow-hidden rounded-3xl border border-border px-4 pb-5 pt-8 text-center sm:mt-9 sm:px-8 sm:pb-6 sm:pt-10">
      <div className="relative">
        <h1 className="text-lg font-semibold text-text-secondary sm:text-xl">Hello, <span className="font-extrabold text-text-primary">{trainerName}!</span> <span aria-hidden="true">👋</span></h1>
        <p className="mt-5 text-[11px] font-bold uppercase tracking-[0.22em] text-text-secondary">{user ? 'Portfolio value' : 'Visible portfolio value'}</p>
        <p data-testid="portfolio-total" aria-live="polite" className="home-portfolio-total my-3 font-black leading-none tracking-tight text-gold"><PriceValue quote={values?.total_value_quote}>{money(values?.total_value)}</PriceValue></p>
        <p className="text-xs text-text-secondary">{user ? 'Your Collections, Binders, Decks, graded cards, and Pokedex, together.' : visibility.data?.is_public ? 'Official collections, shared binders, published graded collections, and Pokedex.' : 'Official collections, shared binders, and published graded collections.'}</p>
        <dl aria-label="Portfolio breakdown" className={`mx-auto mt-7 grid max-w-4xl gap-2 sm:gap-3 ${user ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5' : breakdown.length === 3 ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'}`}>
          {breakdown.map(({ label, icon: Icon, tone, value }) => <div key={value} className={`home-value-card min-w-0 rounded-2xl border border-border p-3 sm:p-4 ${breakdown.length % 2 === 1 && breakdown.length > 3 ? 'last:col-span-2 sm:last:col-span-1' : ''}`} style={{ '--home-tone': tone }} title={value === 'pokedex_value' ? 'Preferred cards marked owned in the Pokedex. Included in the portfolio total.' : undefined}>
            <dt className="flex flex-col items-center justify-center gap-1.5 text-[11px] font-semibold text-text-secondary sm:flex-row sm:text-xs"><Icon size={15} className="home-tone" aria-hidden="true" />{label}</dt>
            <dd className="mt-2 break-words text-sm font-extrabold tabular-nums text-text-primary sm:text-lg" style={{ overflowWrap: 'anywhere' }}><PriceValue quote={values?.[`${value}_quote`]}>{value === 'pokedex_value' && values?.pokedex_owned_cards > 0 && values.pokedex_value == null ? '—' : money(values?.[value])}</PriceValue>{value === 'pokedex_value' && values?.pokedex_unpriced_owned_quantity > 0 && <p className="mt-1 text-[10px] font-medium text-text-muted">{values.pokedex_unpriced_owned_quantity} unpriced</p>}</dd>
          </div>)}
        </dl>
        <dl aria-label="Owned card counts" className="mx-auto mt-5 grid max-w-sm grid-cols-2 gap-3">
          <div className="min-w-0 rounded-xl border border-border bg-bg-card p-3" title="Each card printing, language, and variant counts once across your lists. Normal and Reverse Holo count separately.">
            <dt className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] font-semibold text-text-secondary"><Star size={13} className="text-green" aria-hidden="true" />Unique cards owned</dt>
            <dd data-testid="home-unique-cards" aria-live="polite" className="mt-1 break-words text-xl font-extrabold tabular-nums text-text-primary">{count(values?.unique_cards)}</dd>
          </div>
          <div className="min-w-0 rounded-xl border border-border bg-bg-card p-3" title="Sum of owned copies recorded in the lists shown here.">
            <dt className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] font-semibold text-text-secondary"><Layers3 size={13} className="text-blue" aria-hidden="true" />Total cards owned</dt>
            <dd data-testid="home-total-cards" aria-live="polite" className="mt-1 break-words text-xl font-extrabold tabular-nums text-text-primary">{count(values?.total_cards)}</dd>
          </div>
        </dl>
        {!user && <p className="mt-3 inline-flex items-center gap-1.5 text-xs text-text-secondary"><Eye size={13} aria-hidden="true" />Public view</p>}
        {values?.unpriced_owned_quantity > 0 && <p className="mt-3 text-xs text-yellow">{values.unpriced_owned_quantity} owned copies are unpriced and excluded from the value.</p>}
        {isError && <p role="alert" className="mt-3 text-sm text-brand-red-light">Could not load card values. Please try again shortly.</p>}
      </div>
    </section>

    <section className="mt-8 sm:mt-9" aria-labelledby="home-navigation-title">
      <div className="mb-4"><h2 id="home-navigation-title" className="text-sm font-extrabold text-text-primary">Explore your collection</h2><p className="mt-1 text-xs text-text-secondary">{user ? 'Pick up where your journey left off.' : 'Take a look around the public collection.'}</p></div>
      <nav aria-label="Home navigation" className={`grid grid-cols-2 gap-3 ${user ? 'sm:grid-cols-3' : ''}`}>
        {navigation.map(({ path, label, description, icon: Icon, tone }) => <div key={path} className="relative min-w-0"><button type="button" aria-label={label}
          className="home-navigation-card group flex h-full min-h-28 w-full min-w-0 flex-col items-start gap-3 rounded-2xl border border-border p-4 text-left sm:flex-row sm:items-center sm:p-5"
          style={{ '--home-tone': tone }} onClick={() => navigate(path)}>
          <span className="home-navigation-icon grid size-11 shrink-0 place-items-center rounded-xl"><Icon size={22} strokeWidth={1.8} aria-hidden="true" /></span>
          <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-text-primary">{label}</span><span className="mt-1 block text-[11px] leading-relaxed text-text-secondary">{description}</span></span>
          <ArrowRight size={16} aria-hidden="true" className="hidden shrink-0 text-text-muted transition-transform group-hover:translate-x-0.5 sm:block" />
        </button>{user?.role === 'admin' && path === '/pokedex' && <div className="absolute right-2 top-2"><PokedexVisibilityButton compact /></div>}</div>)}
      </nav>
    </section>

    {toolsNavigation.length > 0 && <section className="mt-8 sm:mt-9" aria-labelledby="home-tools-title">
      <div className="mb-4"><h2 id="home-tools-title" className="text-sm font-extrabold text-text-primary">Tools</h2><p className="mt-1 text-xs text-text-secondary">{user ? 'Shop trackers, proxy printing, and collector utilities.' : 'Public collector tools and published external shops.'}</p></div>
      <nav aria-label="Tools navigation" className={`grid grid-cols-2 gap-3 ${toolsNavigation.length >= 3 ? 'sm:grid-cols-3' : ''}`}>
        {toolsNavigation.map(({ path, label, description, icon: Icon, tone }) => <div key={path} className="relative min-w-0"><button type="button" aria-label={label}
          className="home-navigation-card group flex h-full min-h-28 w-full min-w-0 flex-col items-start gap-3 rounded-2xl border border-border p-4 text-left sm:flex-row sm:items-center sm:p-5"
          style={{ '--home-tone': tone }} onClick={() => navigate(path)}>
          <span className="home-navigation-icon grid size-11 shrink-0 place-items-center rounded-xl"><Icon size={22} strokeWidth={1.8} aria-hidden="true" /></span>
          <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-text-primary">{label}</span><span className="mt-1 block text-[11px] leading-relaxed text-text-secondary">{description}</span></span>
          <ArrowRight size={16} aria-hidden="true" className="hidden shrink-0 text-text-muted transition-transform group-hover:translate-x-0.5 sm:block" />
        </button></div>)}
      </nav>
    </section>}
    <HomeContacts />
    <p className="mt-6 text-center text-[11px] text-text-secondary">Every card has a story. Keep yours together.</p>
  </div>
}

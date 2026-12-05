import english from '../../src/i18n/locales/en.json' with { type: 'json' }
import { useSyncExternalStore } from 'react'
import { notifyDemo } from './demo-data.mjs'
import { changeDemoRole, demoState, getDemoRevision, getDemoRole, subscribeDemo, updateDemoSettings, updateDemoUser, changed } from './demo-api.mjs'

export const setDemoRole = changeDemoRole
const money = value => value == null ? '—' : new Intl.NumberFormat('en', { style: 'currency', currency: demoState.settings.currency }).format(Number(value) || 0)
const subscribe = () => useSyncExternalStore(subscribeDemo, getDemoRevision, getDemoRevision)
export const useAuth = () => { subscribe(); return { user: getDemoRole() === 'admin' ? demoState.user : null, loading: false, updateCurrentUser: updateDemoUser, logout: () => notifyDemo('Demo logout — use the catalog role switch to review guests') } }
export const useShoppingCart = () => { subscribe(); return { items: demoState.cartItems, busy: false, loading: false, openEditor: () => notifyDemo('Cart editor is not connected in this preview'), change: async updater => { demoState.cartItems = updater(demoState.cartItems); changed() } } }
export const useSettings = () => { subscribe(); return {
  settings: demoState.settings, updateSettings: updateDemoSettings, loaded: true,
  reloadSettings: async () => changed(), convertEurToDisplay: value => value, convertDisplayToEur: value => value,
  t: key => key.split('.').reduce((value, part) => value?.[part], english) ?? key,
  language: 'en', currency: demoState.settings.currency, currencySymbol: '€', pricePrimary: 'market', pricePrimaryField: 'price_market',
  exchangeRateReady: true, usdExchangeRateReady: true, exchangeRateStale: false, exchangeRateDate: '2026-12-05', exchangeRate: 1, usdExchangeRate: 1, exchangeRateLoading: false, usdExchangeRateLoading: false,
  crossLanguagePriceFallback: true, crossLanguageImageFallback: true,
  priceDisplay: ['market'], formatPrice: money, formatUsdPrice: money, formatCataloguePrice: money,
} }

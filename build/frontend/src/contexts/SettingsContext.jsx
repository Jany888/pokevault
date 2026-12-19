import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react'
import en from '../i18n/en'
import { priceFieldFromPrimary } from '../utils/prices'
import { normalizeTcgdexLanguageCsv } from '../utils/tcgdexLanguages'
import { currencySymbolFor, formatSelectedCurrency, rateForSelectedCurrency } from '../utils/currencyFormatting'
import { useAuth } from './AuthContext'

const DEFAULT_SETTINGS = {
  scanner_enabled: 'false',
  public_shops_enabled: 'true',
  public_proxies_enabled: 'true',
  public_scanner_enabled: 'true',
  public_binder_planner_enabled: 'true',
  public_trade_calculator_enabled: 'true',
  public_logo_generator_enabled: 'true',
  language: 'en',
  price_display: '["trend", "avg", "avg1", "avg7", "avg30", "low"]',
  price_primary: 'trend',
  preferred_price_source: 'pricecharting',
  portfolio_display_mode: 'portfolio_value',
  tcgdex_sync_languages: 'en',
  tcgdex_digital_sets_enabled: 'true',
  cross_language_price_fallback: 'true',
  cross_language_image_fallback: 'true',
  set_overview_filters: '{}',
  hidden_set_ids: '[]',
  debug_mode: 'false',
  public_profiles_enabled: 'false',
  prefer_own_card_photos: 'false',
  fx_rate_type: 'exchangeRate',
}

const LANGUAGE_STORAGE_KEY = 'app_language'
const CURRENCY_STORAGE_KEY = 'app_currency'

// The backend stays the source of truth for the language and currency, but these
// small local copies preserve the user's selected display preference for first paint.
function readCachedLanguage() {
  return 'en'
}

function cacheLanguage(language) {
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en')
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the backend copy still holds.
  }
}

function readCachedCurrency() {
  try {
    const cached = localStorage.getItem(CURRENCY_STORAGE_KEY)
    return cached && /^[A-Z]{3}$/.test(cached) ? cached : null
  } catch {
    return null
  }
}

function cacheCurrency(currency) {
  const normalized = String(currency || '').trim().toUpperCase()
  if (!/^[A-Z]{3}$/.test(normalized)) return
  try {
    localStorage.setItem(CURRENCY_STORAGE_KEY, normalized)
  } catch {
    // Storage can be unavailable; the backend setting remains authoritative.
  }
}

function initialSettings() {
  return {
    ...DEFAULT_SETTINGS,
    language: readCachedLanguage() || DEFAULT_SETTINGS.language,
    currency: readCachedCurrency() || 'EUR',
  }
}

const SettingsContext = createContext(null)

export function SettingsProvider({ children }) {
  const { user, loading: authLoading } = useAuth()
  const [settings, setSettings] = useState(initialSettings)
  const [loaded, setLoaded] = useState(false)
  const [reloadVersion, setReloadVersion] = useState(0)
  const [exchangeRate, setExchangeRate] = useState(() => (
    (settings.currency || 'EUR').toUpperCase() === 'EUR' ? 1 : null
  ))
  const [exchangeRateReady, setExchangeRateReady] = useState(() => (
    (settings.currency || 'EUR').toUpperCase() === 'EUR'
  ))
  const [exchangeRateCurrency, setExchangeRateCurrency] = useState(() => (
    (settings.currency || 'EUR').toUpperCase() === 'EUR' ? 'EUR' : null
  ))
  const [usdToDisplayRate, setUsdToDisplayRate] = useState(() => (
    (settings.currency || 'EUR').toUpperCase() === 'USD' ? 1 : null
  ))
  const [usdToDisplayRateCurrency, setUsdToDisplayRateCurrency] = useState(() => (
    (settings.currency || 'EUR').toUpperCase() === 'USD' ? 'USD' : null
  ))
  const [exchangeRateStale, setExchangeRateStale] = useState(false)
  const [exchangeRateDate, setExchangeRateDate] = useState(null)
  const [exchangeRateSyncedAt, setExchangeRateSyncedAt] = useState(null)
  const [usdToEurRate, setUsdToEurRate] = useState(null)

  // Load settings from backend once auth mode is known. Single-user mode has no
  // token, but the backend still auto-authenticates the bootstrap admin.
  useEffect(() => {
    if (authLoading) return

    setLoaded(false)
    let cancelled = false
    const token = localStorage.getItem('token')
    const headers = token ? { Authorization: `Bearer ${token}` } : {}
    const loadSettings = () => fetch(user ? '/api/settings/' : '/api/settings/public-pricing', { headers })
      .then(r => {
        if (!r.ok) throw new Error('Settings load failed')
        return r.json()
      })
      .then(data => {
        if (cancelled) return
        const language = 'en'
        cacheLanguage(language)
        cacheCurrency(data.currency)
        setSettings(prev => ({
          ...(user ? prev : DEFAULT_SETTINGS),
          ...data,
          language: language || prev.language,
          tcgdex_sync_languages: normalizeTcgdexLanguageCsv(data.tcgdex_sync_languages || prev.tcgdex_sync_languages),
        }))
        setLoaded(true)
      })
      .catch(() => {
        // Backend not available, use defaults
        if (!cancelled) setLoaded(true)
      })
    loadSettings()
    const refresh = user ? null : window.setInterval(loadSettings, 30000)
    return () => { cancelled = true; if (refresh) window.clearInterval(refresh) }
  }, [authLoading, user?.id, reloadVersion])

  const lang = 'en'

  // Exchange-rate requests use the backend's shared database cache. EUR and USD
  // are synchronized in both directions so selecting another currency later can
  // still use the most recently saved rate while offline.
  useEffect(() => {
    const token = localStorage.getItem('token')
    if (authLoading) return
    const fetchExchangeRate = async (from, to) => {
      try {
        const headers = token ? { Authorization: `Bearer ${token}` } : {}
        const params = new URLSearchParams({ from, to })
        const response = await fetch(`/api/settings/exchange-rate?${params}`, { headers })
        if (!response.ok) return null
        const data = await response.json()
        const rate = Number(data.rate)
        if (!Number.isFinite(rate) || rate <= 0) return null
        return {
          rate,
          stale: Boolean(data.stale),
          providerDate: data.provider_date || null,
          syncedAt: data.synced_at || null,
        }
      } catch {
        return null
      }
    }

    const curr = (settings.currency || 'EUR').toUpperCase()
    const usesEurBaseDirectly = curr === 'EUR'
    const usesUsdBaseDirectly = curr === 'USD'
    const eurPair = usesEurBaseDirectly ? ['EUR', 'USD'] : ['EUR', curr]
    const usdPair = usesUsdBaseDirectly ? ['USD', 'EUR'] : ['USD', curr]
    let cancelled = false

    setExchangeRateReady(usesEurBaseDirectly)
    setExchangeRateCurrency(usesEurBaseDirectly ? 'EUR' : null)
    setExchangeRate(usesEurBaseDirectly ? 1 : null)
    setUsdToDisplayRate(usesUsdBaseDirectly ? 1 : null)
    setUsdToDisplayRateCurrency(usesUsdBaseDirectly ? 'USD' : null)
    setExchangeRateStale(false)
    setExchangeRateDate(null)
    setExchangeRateSyncedAt(null)
    setUsdToEurRate(null)

    Promise.all([
      fetchExchangeRate(...eurPair),
      fetchExchangeRate(...usdPair),
      usesEurBaseDirectly || usesUsdBaseDirectly ? Promise.resolve(null) : fetchExchangeRate('USD', 'EUR'),
    ]).then(([eurQuote, usdQuote, euroQuote]) => {
      if (cancelled) return

      if (usesEurBaseDirectly) {
        setExchangeRate(1)
        setExchangeRateCurrency('EUR')
        setExchangeRateReady(true)
      } else if (eurQuote) {
        setExchangeRate(eurQuote.rate)
        setExchangeRateCurrency(curr)
        setExchangeRateReady(true)
      } else {
        setExchangeRate(null)
        setExchangeRateCurrency(null)
        setExchangeRateReady(false)
      }

      const usdRate = usesUsdBaseDirectly ? 1 : (usdQuote?.rate ?? null)
      setUsdToDisplayRate(usdRate)
      setUsdToDisplayRateCurrency(usdRate == null ? null : curr)
      setUsdToEurRate((usesEurBaseDirectly || usesUsdBaseDirectly ? usdQuote : euroQuote)?.rate ?? null)
      const staleQuote = [eurQuote, usdQuote].find(quote => quote?.stale)
      const statusQuote = staleQuote || (usesEurBaseDirectly ? usdQuote : eurQuote)
      setExchangeRateStale(Boolean(staleQuote))
      setExchangeRateDate(statusQuote?.providerDate || null)
      setExchangeRateSyncedAt(statusQuote?.syncedAt || null)
    })

    return () => { cancelled = true }
  }, [settings.currency, settings.fx_rate_type, authLoading, user?.id])

  // Update one or more settings
  const updateSettings = useCallback(async (updates) => {
    if (!user) throw new Error('Administrator login required')
    const normalizedUpdates = { ...updates, language: 'en' }
    const next = { ...settings, ...normalizedUpdates }
    setSettings(next)
    try {
      const token = localStorage.getItem('token')
      const headers = { 'Content-Type': 'application/json' }
      if (token) headers.Authorization = `Bearer ${token}`

      const resp = await fetch('/api/settings/', {
        method: 'PUT',
        headers,
        body: JSON.stringify(normalizedUpdates),
      })
      if (!resp.ok) throw new Error('Save failed')
      const saved = await resp.json()
      const language = 'en'
      cacheLanguage(language)
      cacheCurrency(saved.currency)
      setSettings(prev => ({
        ...prev,
        ...saved,
        language: language || prev.language,
      }))
    } catch (err) {
      setSettings(settings)
      console.error('Failed to save settings:', err)
      throw err
    }
  }, [settings, user?.id])

  const msgs = en

  // Translation helper
  const t = useCallback((path) => {
    const parts = path.split('.')
    let val = msgs
    for (const part of parts) {
      val = val?.[part]
      if (val === undefined) break
    }
    if (val === undefined) {
      // Fallback to English
      let fallback = en
      for (const part of parts) {
        fallback = fallback?.[part]
        if (fallback === undefined) break
      }
      return fallback ?? path
    }
    return val
  }, [msgs])

  // Parse price_display JSON safely
  const getPriceDisplay = useCallback(() => {
    try {
      const val = settings.price_display
      if (Array.isArray(val)) return val
      return JSON.parse(val || '["trend", "avg", "avg1", "avg7", "avg30", "low"]')
    } catch {
      return ['trend', 'avg', 'avg1', 'avg7', 'avg30', 'low']
    }
  }, [settings.price_display])

  const getPricePrimary = useCallback(() => {
    return settings.price_primary || 'trend'
  }, [settings.price_primary])

  const requestedCurrency = (settings.currency || 'EUR').toUpperCase()
  const moneyExchangeRateReady = requestedCurrency === 'EUR'
    ? exchangeRateReady && exchangeRateCurrency === 'EUR'
    : exchangeRateReady && exchangeRateCurrency === requestedCurrency
  const currency = requestedCurrency
  const currencySymbol = useMemo(
    () => currencySymbolFor(currency, lang),
    [currency, lang],
  )
  const pricePrimary = getPricePrimary()
  const pricePrimaryField = priceFieldFromPrimary(pricePrimary)
  const displayRate = moneyExchangeRateReady ? exchangeRate : null
  const usdDisplayRate = rateForSelectedCurrency(
    usdToDisplayRate,
    usdToDisplayRateCurrency,
    requestedCurrency,
  )

  const convertEurToDisplay = useCallback((eurAmount) => {
    if (eurAmount == null || !Number.isFinite(Number(eurAmount)) || displayRate == null) return null
    return Number(eurAmount) * displayRate
  }, [displayRate])

  const convertDisplayToEur = useCallback((displayAmount) => {
    if (displayAmount == null || !Number.isFinite(Number(displayAmount)) || displayRate == null) return null
    return Number(displayAmount) / displayRate
  }, [displayRate])

  const formatPrice = useCallback((eurAmount) => {
    const selected = formatSelectedCurrency(eurAmount, currency, displayRate, lang)
    return currency === 'EUR' || eurAmount == null ? selected : `${selected} (${formatSelectedCurrency(eurAmount, 'EUR', 1, lang)})`
  }, [currency, displayRate, lang])

  const formatUsdPrice = useCallback((usdAmount) => {
    const selected = formatSelectedCurrency(usdAmount, currency, usdDisplayRate, lang)
    return currency === 'EUR' || usdAmount == null ? selected : `${selected} (${formatSelectedCurrency(usdAmount, 'EUR', usdToEurRate, lang)})`
  }, [currency, usdDisplayRate, usdToEurRate, lang])

  const formatCataloguePrice = useCallback((amount, code = currency) => (
    formatSelectedCurrency(amount, code, 1, lang)
  ), [currency, lang])

  return (
    <SettingsContext.Provider value={{
      settings,
      reloadSettings: () => setReloadVersion(version => version + 1),
      updateSettings,
      t,
      language: lang,
      priceDisplay: getPriceDisplay(),
      pricePrimary,
      pricePrimaryField,
      loaded,
      currency,
      currencySymbol,
      exchangeRate: displayRate,
      exchangeRateReady: moneyExchangeRateReady,
      usdExchangeRateReady: usdDisplayRate != null,
      exchangeRateStale,
      exchangeRateDate,
      exchangeRateSyncedAt,
      convertEurToDisplay,
      convertDisplayToEur,
      formatPrice,
      formatUsdPrice,
      formatCataloguePrice,
    }}>
      {children}
    </SettingsContext.Provider>
  )
}

export function useSettings() {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error('useSettings must be used within SettingsProvider')
  return ctx
}

export default SettingsContext

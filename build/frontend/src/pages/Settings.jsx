import PokeBallLoader from '../components/PokeBallLoader'
import { lazy, Suspense, useState, useRef, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { FileText, RefreshCw, Download, Upload, Plus, Pencil, Trash2, User, UserCheck, UserX, Zap, Copy } from 'lucide-react'
import {
  getSyncStatus, triggerSync, triggerAllPriceSync,
  downloadBackup, restoreBackup, exportCSV,
  getSetting, setSetting, getTelegramStatus, saveSettings,
  changePassword, changeAvatar, changeUsername,
  getCustomMatches, downloadDebugLog,
  getProfile, updateProfile,
  deleteAllCollectionCardPhotos,
  getApiErrorMessage,
} from '../api/client'
import api from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { useTheme } from '../hooks/useTheme'
import { useSettings } from '../contexts/SettingsContext'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import Modal from '../components/ui/Modal'
import AvatarPicker from '../components/AvatarPicker'
import ScannerSettingsPanel from '../components/ScannerSettingsPanel'
import SyncManager from '../components/SyncManager'
import FetchSchedules from '../components/FetchSchedules'
import VariantArtworkManager from '../components/VariantArtworkManager'
import PriceChartingSettings from '../components/PriceChartingSettings'
import CatalogueTransfer from '../components/CatalogueTransfer'
import ContactSettings from '../components/ContactSettings'
import BinderPlannerSizesSettings from '../components/BinderPlannerSizesSettings'
import SearchableCheckboxList from '../components/ui/SearchableCheckboxList'
import { formatDistanceToNow } from 'date-fns'
import toast from 'react-hot-toast'
import { CARD_DOWNLOAD_LANGUAGE_CODES, TCGDEX_LANGUAGES, normalizeTcgdexLanguageCsv } from '../utils/tcgdexLanguages'
import { currencyOptionsFor } from '../utils/currencyOptions'
import { invalidateCollectionPhotoState, invalidateTcgdexFilterLanguages } from '../utils/queryInvalidation'
import LoadingIndicator from '../components/ui/LoadingIndicator'

const SharedCartHistory = lazy(() => import('../components/cart/SharedCartHistory'))

function SectionHeader({ title }) {
  return (
    <p className="text-[10px] font-black uppercase tracking-[0.2em] text-text-muted px-1 mb-3">
      {title}
    </p>
  )
}

function SettingsCard({ children }) {
  return (
    <div
      className="rounded-2xl overflow-hidden"
      style={{
        background: 'rgba(255,255,255,0.04)',
        border: '1px solid rgba(255,255,255,0.07)',
      }}
    >
      {children}
    </div>
  )
}

function SettingsRow({ label, description, children, last }) {
  return (
    <div
      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4 px-4 py-3.5"
      style={!last ? { borderBottom: '1px solid rgba(255,255,255,0.05)' } : {}}
    >
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-text-primary">{label}</p>
        {description && (
          <p className="text-xs text-text-muted mt-0.5" style={{overflowWrap:"anywhere"}}>{description}</p>
        )}
      </div>
      <div className="flex-shrink-0 w-full sm:w-auto">{children}</div>
    </div>
  )
}

function Toggle({ value, onChange, label, disabled = false }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!value)}
      disabled={disabled}
      className={`relative w-11 h-6 rounded-full transition-colors duration-200 ${
        value ? 'bg-brand-red' : 'bg-bg-elevated border border-border'
      } ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
      aria-pressed={value}
      aria-label={label}
    >
      <span
        className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform duration-200 ${
          value ? 'translate-x-5' : 'translate-x-0'
        }`}
      />
    </button>
  )
}

function SelectControl({ value, options, onChange, disabled = false }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      className={`select w-full max-w-full sm:w-auto text-xs font-semibold ${disabled ? 'cursor-not-allowed opacity-60' : ''}`}
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  )
}

function TcgdexLanguageControl({ value, onChange, onDownload, disabled, running, selectedLabel, fallbackNote, downloadLabel, runningLabel, checkboxAction = 'Download' }) {
  const selected = new Set(normalizeTcgdexLanguageCsv(value).split(','))
  const languages = TCGDEX_LANGUAGES.filter(language => CARD_DOWNLOAD_LANGUAGE_CODES.includes(language.code) || selected.has(language.code))

  const toggle = (lang) => {
    const next = new Set(selected)
    if (next.has(lang)) {
      if (next.size === 1) return
      next.delete(lang)
    } else {
      next.add(lang)
    }
    const normalized = TCGDEX_LANGUAGES
      .map((language) => language.code)
      .filter((code) => next.has(code))
      .join(',')
    onChange(normalized || 'en')
  }

  return (
    <div className="space-y-2">
      <SearchableCheckboxList
        items={languages}
        selectedCount={selected.size}
        getSearchText={language => `${language.name} ${language.code}`}
        searchPlaceholder="Search languages…"
        searchLabel={`Search ${checkboxAction.toLowerCase()} languages`}
        emptyMessage="No matching languages."
        listClassName="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2"
      >
        {filteredLanguages => filteredLanguages.map((language) => (
          <label
            key={language.code}
            className={`flex min-w-0 items-center gap-2 px-2 py-2 rounded-lg text-xs font-semibold text-left transition-colors border ${
              selected.has(language.code)
                ? 'bg-brand-red text-white border-brand-red'
                : 'bg-bg-card text-text-muted border-border hover:text-text-primary'
            }`}
            title={language.name}
          >
            <input type="checkbox" checked={selected.has(language.code)} disabled={disabled || (selected.has(language.code) && selected.size === 1)}
              onChange={() => toggle(language.code)} aria-label={`${checkboxAction} ${language.name} cards`} />
            <span className="min-w-0 break-words">{language.name}</span>
          </label>
        ))}
      </SearchableCheckboxList>
      <button type="button" className="btn-primary w-full whitespace-normal text-xs" disabled={disabled} onClick={onDownload}>
        <Download size={15} className="shrink-0" /> {running ? runningLabel : downloadLabel}
      </button>
      <p className="text-[11px] text-text-muted leading-relaxed">
        {selected.size} {selectedLabel}. {fallbackNote}
      </p>
    </div>
  )
}


// ─── Main Page ────────────────────────────────────────────────────────────────

export default function Settings() {
  const fileInputRef = useRef(null)
  const [restoring, setRestoring] = useState(false)
  const [showAvatarPicker, setShowAvatarPicker] = useState(false)
  const [editingUsername, setEditingUsername] = useState(false)
  const [usernameInput, setUsernameInput] = useState('')
  const [selectedSyncLanguages, setSelectedSyncLanguages] = useState(null)
  const [selectedDisplayLanguages, setSelectedDisplayLanguages] = useState(null)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { user, updateCurrentUser } = useAuth()
  const { settings, updateSettings, t, pricePrimaryField, loaded: settingsLoaded, currency: displayCurrency, exchangeRateReady, usdExchangeRateReady, exchangeRateStale, exchangeRateDate } = useSettings()
  const { data: currencyMetadata, isError: currencyListError } = useQuery({
    queryKey: ['currencies'],
    queryFn: () => api.get('/settings/currencies').then(r => r.data),
    staleTime: 24 * 60 * 60 * 1000,
  })
  const currencyList = currencyMetadata?.currencies || []
  const confirmDialog = useConfirmDialog()
  const publicProfilesEnabled = settings.public_profiles_enabled === 'true'
  const { theme, setTheme, themes } = useTheme()
  const [activeTab, setActiveTab] = useState('general')
  const [dataAction, setDataAction] = useState('')

  const [debugModeEnabled, setDebugModeEnabled] = useState(false)
  const [cardPhotosDeleting, setCardPhotosDeleting] = useState(false)

  // Notification settings
  const [priceAlertsEnabled, setPriceAlertsEnabled] = useState(false)
  const [alertThreshold, setAlertThreshold] = useState('10')

  // Load individual settings from backend

  const { data: priceAlertsData } = useQuery({
    queryKey: ['setting', 'price_alerts_enabled'],
    queryFn: () => getSetting('price_alerts_enabled').catch(() => ({ value: 'false' })),
  })

  const { data: alertThresholdData } = useQuery({
    queryKey: ['setting', 'price_alert_threshold'],
    queryFn: () => getSetting('price_alert_threshold').catch(() => ({ value: '10' })),
  })

  // Public profile
  const [profilePublic, setProfilePublic] = useState(false)
  const [publicShowValues, setPublicShowValues] = useState(false)
  const [wishlistVisibility, setWishlistVisibility] = useState('private')
  const [profileDirty, setProfileDirty] = useState(false)
  const [publicFeatureSaving, setPublicFeatureSaving] = useState(false)

  const { data: profileData } = useQuery({
    queryKey: ['profile'],
    queryFn: () => getProfile(),
  })

  useEffect(() => {
    if (profileData && !profileDirty) {
      setProfilePublic(!!profileData.is_profile_public)
      setPublicShowValues(!!profileData.public_show_values)
      setWishlistVisibility(profileData.wishlist_visibility || 'private')
    }
  }, [profileData, profileDirty])


  const [telegramBotToken, setTelegramBotToken] = useState('')
  const [telegramBotTokenDirty, setTelegramBotTokenDirty] = useState(false)
  const [telegramChatId, setTelegramChatId] = useState('')
  const [telegramChatIdDirty, setTelegramChatIdDirty] = useState(false)


  const { data: telegramBotTokenData } = useQuery({
    queryKey: ['setting', 'telegram_bot_token'],
    queryFn: () => getSetting('telegram_bot_token').catch(() => ({ value: '' })),
  })

  const { data: telegramChatIdData } = useQuery({
    queryKey: ['setting', 'telegram_chat_id'],
    queryFn: () => getSetting('telegram_chat_id').catch(() => ({ value: '' })),
  })

  const { data: telegramStatus } = useQuery({
    queryKey: ['telegram-status'],
    queryFn: () => getTelegramStatus().catch(() => ({ configured: false })),
  })

  const { data: syncStatus } = useQuery({
    queryKey: ['sync-status'],
    queryFn: () => getSyncStatus().then((r) => r.data),
    refetchInterval: 10000,
  })

  const { data: customMatches = [] } = useQuery({
    queryKey: ['custom-matches'],
    queryFn: () => getCustomMatches().then((r) => r.data),
    refetchInterval: 60000,
  })

  // Sync fetched data → local state

  useEffect(() => {
    if (priceAlertsData?.value) setPriceAlertsEnabled(priceAlertsData.value === 'true')
  }, [priceAlertsData])

  useEffect(() => {
    if (alertThresholdData?.value) setAlertThreshold(alertThresholdData.value)
  }, [alertThresholdData])

  useEffect(() => {
    setDebugModeEnabled(settings.debug_mode === 'true')
  }, [settings.debug_mode])


  useEffect(() => {
    if (telegramBotTokenData?.value !== undefined && !telegramBotTokenDirty) setTelegramBotToken(telegramBotTokenData.value)
  }, [telegramBotTokenData])

  useEffect(() => {
    if (telegramChatIdData?.value !== undefined && !telegramChatIdDirty) setTelegramChatId(telegramChatIdData.value)
  }, [telegramChatIdData])

  // Sync mutation (full)
  const syncMutation = useMutation({
    mutationFn: async (languages) => {
      await updateSettings({ tcgdex_sync_languages: normalizeTcgdexLanguageCsv(languages), card_display_languages: settings.card_display_languages || settings.tcgdex_sync_languages || 'en' })
      return triggerSync()
    },
    onSuccess: (result) => {
      setSelectedSyncLanguages(null)
      invalidateTcgdexFilterLanguages(queryClient)
      queryClient.invalidateQueries({ queryKey: ['sync-status'] })
      if (result?.status === 'running') toast('A card sync is already running. The selected card languages have been saved.')
      else toast.success(t('settings.syncStarted'))
      setTimeout(() => queryClient.invalidateQueries(), 5000)
    },
    onError: () => toast.error(t('settings.syncFailed')),
  })

  // Forced price sync mutation (all tracked collection/wishlist/binder cards)
  const allPriceSyncMutation = useMutation({
    mutationFn: triggerAllPriceSync,
    onSuccess: () => {
      toast.success(t('settings.syncStarted'))
      setTimeout(() => queryClient.invalidateQueries(), 5000)
    },
    onError: () => toast.error(t('settings.syncFailed')),
  })

  const avatarMutation = useMutation({
    mutationFn: (avatarId) => changeAvatar(avatarId),
    onSuccess: (updatedUser) => {
      updateCurrentUser(updatedUser)
      localStorage.setItem('lastUserAvatar', updatedUser.avatar_id || '')
      toast.success(t('auth.avatarChanged'))
    },
    onError: (err) => toast.error(err.response?.data?.detail || t('common.error')),
  })

  const profileMutation = useMutation({
    mutationFn: (data) => updateProfile(data),
    onSuccess: (data) => {
      queryClient.setQueryData(['profile'], data)
      queryClient.invalidateQueries({ queryKey: ['leaderboard'] })
      setProfilePublic(!!data.is_profile_public)
      setPublicShowValues(!!data.public_show_values)
      setWishlistVisibility(data.wishlist_visibility || 'private')
      setProfileDirty(false)
      toast.success(t('settings.saved'))
    },
    onError: (err) => toast.error(err.response?.data?.detail || t('settings.saveFailed')),
  })

  const savePublicProfile = () => {
    profileMutation.mutate({
      is_profile_public: profilePublic,
      public_show_values: publicShowValues,
      wishlist_visibility: wishlistVisibility,
    })
  }

  const publicHandle = profileData?.public_handle || ''
  const publicHandleError = profileData?.public_handle_error || ''
  const publicProfileUrl = publicHandle ? `${window.location.origin}/u/${publicHandle}` : ''
  const publicProfileSaveDisabled = profileMutation.isPending || (profilePublic && !publicHandle)

  const handlePublicProfilesToggle = async (enabled) => {
    setPublicFeatureSaving(true)
    try {
      await updateSettings({ public_profiles_enabled: enabled ? 'true' : 'false' })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['profile'] }),
        queryClient.invalidateQueries({ queryKey: ['binders'] }),
        queryClient.invalidateQueries({ queryKey: ['leaderboard'] }),
      ])
      toast.success(t('settings.saved'))
    } catch {
      toast.error(t('settings.saveFailed'))
    } finally {
      setPublicFeatureSaving(false)
    }
  }

  const copyPublicProfileUrl = async () => {
    try {
      await navigator.clipboard.writeText(publicProfileUrl)
      toast.success(t('settings.linkCopied'))
    } catch {
      toast.error(t('settings.linkCopyFailed'))
    }
  }

  const isRunning = syncStatus?.is_running || syncStatus?.is_price_sync_running || syncMutation.isPending || allPriceSyncMutation.isPending

  // Save helper
  const saveSetting = async (key, value) => {
    try {
      await setSetting(key, value)
      queryClient.invalidateQueries({ queryKey: ['setting', key] })
      toast.success(t('settings.saved'))
    } catch {
      toast.error(t('settings.saveFailed'))
    }
  }

  const handlePriceAlertsToggle = async (val) => {
    setPriceAlertsEnabled(val)
    await saveSetting('price_alerts_enabled', val ? 'true' : 'false')
  }

  const handleAlertThresholdBlur = async () => {
    await saveSetting('price_alert_threshold', alertThreshold)
  }

  const handleCurrencyChange = async (val) => {
    try {
      await updateSettings({ currency: val })
        queryClient.invalidateQueries()
      toast.success(t('settings.saved'))
    } catch {
      toast.error(t('settings.saveFailed'))
    }
  }

  const handleRateTypeChange = async (value) => {
    try {
      await updateSettings({ fx_rate_type: value })
        queryClient.invalidateQueries()
      toast.success(t('settings.saved'))
    } catch {
      toast.error(t('settings.saveFailed'))
    }
  }

  const handleTcgdexSyncLanguagesChange = (val) => setSelectedSyncLanguages(normalizeTcgdexLanguageCsv(val))
  const displayLanguagesMutation = useMutation({
    mutationFn: () => updateSettings({ card_display_languages: normalizeTcgdexLanguageCsv(selectedDisplayLanguages ?? settings.card_display_languages ?? settings.tcgdex_sync_languages ?? 'en') }),
    onSuccess: async () => { setSelectedDisplayLanguages(null); await queryClient.invalidateQueries(); toast.success('Displayed card languages saved') },
    onError: () => toast.error(t('settings.saveFailed')),
  })

  const handleDebugModeToggle = async (enabled) => {
    setDebugModeEnabled(enabled)
    try {
      await updateSettings({ debug_mode: enabled ? 'true' : 'false' })
      queryClient.invalidateQueries({ queryKey: ['setting', 'debug_mode'] })
      toast.success(t('settings.saved'))
    } catch {
      setDebugModeEnabled(!enabled)
      toast.error(t('settings.saveFailed'))
    }
  }

  const handlePhotoPreferenceToggle = async (enabled) => {
    try {
      await updateSettings({ prefer_own_card_photos: enabled ? 'true' : 'false' })
      invalidateCollectionPhotoState(queryClient)
      toast.success(t('settings.saved'))
    } catch {
      toast.error(t('settings.saveFailed'))
    }
  }

  const handleDeleteCardPhotos = async () => {
    const confirmed = await confirmDialog({
      title: t('settings.deleteCardPhotosFirstWarning'),
      message: t('settings.deleteCardPhotosConfirm'),
      confirmLabel: t('settings.reviewPhotoDeletion'),
      destructive: true,
    })
    if (!confirmed) return
    const finalConfirmed = await confirmDialog({
      title: t('settings.deleteCardPhotosFinalWarning'),
      message: t('settings.deleteCardPhotosFinalConfirm'),
      confirmLabel: t('settings.permanentlyDeleteCardPhotos'),
      destructive: true,
    })
    if (!finalConfirmed) return
    setCardPhotosDeleting(true)
    try {
      await deleteAllCollectionCardPhotos()
      invalidateCollectionPhotoState(queryClient)
      toast.success(t('settings.cardPhotosDeleted'))
    } catch {
      toast.error(t('settings.cardPhotosDeleteFailed'))
    } finally {
      setCardPhotosDeleting(false)
    }
  }

  const handleAdminBooleanSettingToggle = async (key, enabled) => {
    try {
      await updateSettings({ [key]: enabled ? 'true' : 'false' })
        if (key === 'tcgdex_digital_sets_enabled' || key === 'cross_language_price_fallback') {
        queryClient.invalidateQueries()
      }
      toast.success(t('settings.saved'))
    } catch {
      toast.error(t('settings.saveFailed'))
    }
  }

  const handleDownloadDebugLog = async () => {
    try {
      await downloadDebugLog()
    } catch {
      toast.error(t('settings.debugLogDownloadFailed'))
    }
  }

  const handleRestoreUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (!/\.(sqlite3|sqlite|db)$/i.test(file.name)) {
      toast.error(t('settings.selectSql'))
      return
    }
    const confirmed = await confirmDialog({
      title: t('common.restore'),
      message: t('settings.restoreConfirm'),
      confirmLabel: t('common.restore'),
      destructive: true,
    })
    if (!confirmed) {
      e.target.value = ''
      return
    }

    setRestoring(true)
    try {
      await restoreBackup(file)
      toast.success(t('settings.restoreSuccess'))
    } catch (err) {
      toast.error(t('settings.errorPrefix') + (err.response?.data?.detail || err.message))
    } finally {
      setRestoring(false)
      e.target.value = ''
    }
  }

  const currentCurrency = settings.currency || 'EUR'
  const currencyOptions = currencyOptionsFor(currencyList, currentCurrency)
  const currencyDescription = currencyListError
    ? t('settings.currencyListUnavailable')
    : ((!exchangeRateReady || !usdExchangeRateReady)
      ? t('settings.currencyRateUnavailable')
      : (exchangeRateStale
        ? `${t('settings.currencyRateCached')} ${exchangeRateDate || ''}`.trim()
        : t('settings.currencyDesc')))
  const exportParams = { price_field: pricePrimaryField, currency: displayCurrency }
  const handleCsvExport = async () => {
    setDataAction('csv')
    try {
      await exportCSV(exportParams)
    } catch (error) {
      toast.error(error.response?.data?.detail || t('common.error'))
    } finally {
      setDataAction('')
    }
  }
  const handleBackupDownload = async () => {
    setDataAction('backup')
    try { await downloadBackup() } catch (error) { toast.error(getApiErrorMessage(error)) } finally { setDataAction('') }
  }
  const currentTcgdexSyncLanguages = normalizeTcgdexLanguageCsv(selectedSyncLanguages ?? settings.tcgdex_sync_languages ?? 'en')
  const currentDisplayLanguages = normalizeTcgdexLanguageCsv(selectedDisplayLanguages ?? settings.card_display_languages ?? settings.tcgdex_sync_languages ?? 'en')
  const digitalSetsEnabled = settings.tcgdex_digital_sets_enabled === 'true'
  const crossLanguagePriceFallback = settings.cross_language_price_fallback !== 'false'
  const crossLanguageImageFallback = settings.cross_language_image_fallback !== 'false'
  const preferOwnCardPhotos = settings.prefer_own_card_photos === 'true'

  const usernameMutation = useMutation({
    mutationFn: (username) => changeUsername(username),
    onSuccess: (updatedUser) => {
      updateCurrentUser(updatedUser)
      queryClient.invalidateQueries({ queryKey: ['profile'] })
      queryClient.invalidateQueries({ queryKey: ['leaderboard'] })
      setEditingUsername(false)
      toast.success(t('common.saved'))
    },
    onError: (error) => toast.error(error.response?.data?.detail || t('common.error')),
  })

  const handleAvatarSelect = (avatarId) => {
    avatarMutation.mutate(avatarId)
  }

  const lastFullSyncText = syncStatus?.last_full_sync?.finished_at
    ? formatDistanceToNow(new Date(syncStatus.last_full_sync.finished_at), { addSuffix: true })
    : t('settings.neverSynced')
  const lastFullSyncDescription = syncStatus?.last_full_sync?.status === 'error'
    ? `${t('settings.lastSyncFailed')} ${lastFullSyncText}${syncStatus.last_full_sync.error_message ? `: ${syncStatus.last_full_sync.error_message}` : ''}`
    : lastFullSyncText

  return (
    <div className="space-y-6 py-6">
      <div className="px-1">
        <h1 className="text-2xl font-black text-text-primary tracking-tight">{t('settings.title')}</h1>
        <p className="text-sm text-text-muted mt-1">{t('settings.appConfig')}</p>
        <button type="button" className="btn-ghost mt-3" onClick={() => navigate('/fetch-logs')}><FileText size={16} /> Fetch Logs</button>
      </div>
      <div className="relative border-b border-border">
        <div className="flex overflow-x-auto scrollbar-none pr-6" style={{ WebkitOverflowScrolling: 'touch' }}>
          {[
            { key: 'general', label: t('settings.tabs.general') },
            ...(user?.role === 'admin' ? [
              { key: 'scanner', label: 'Scanner' },
              { key: 'sync', label: t('settings.tabs.dataSync') },
              { key: 'schedules', label: 'Schedules' },
              { key: 'pricing', label: 'Pricing' },
              { key: 'artwork', label: 'Card images' },
              { key: 'cart-history', label: 'Cart history' },
            ] : []),
            { key: 'notifications', label: t('settings.tabs.notifications') },
            { key: 'account', label: 'Account' },
          ].map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`px-3 py-2 text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors border-b-2 flex-shrink-0 ${
                activeTab === tab.key ? 'border-brand-red text-brand-red' : 'border-transparent text-text-muted hover:text-text-primary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-bg to-transparent sm:hidden"
        />
      </div>

      {activeTab === 'general' && (
        <>
          <ContactSettings />
          <BinderPlannerSizesSettings />
          {user?.role === 'admin' && (
            <section className="space-y-1" aria-label="Public tools visibility">
              <SectionHeader title="Public Tools (Guest Access)" />
              <SettingsCard>
                {[
                  {
                    key: 'public_shops_enabled',
                    label: 'External Shops',
                    description: 'Allow guests to browse published Cardmarket shops under Tools → Shops.',
                  },
                  {
                    key: 'public_proxies_enabled',
                    label: 'Proxy Generator',
                    description: 'Allow guests to build printable proxy PDFs locally under Tools → Proxy Generator.',
                  },
                  {
                    key: 'public_scanner_enabled',
                    label: 'Card Scanner',
                    description: 'Allow guests to scan cards using the free local Image Hash engine (/scanner & top bar icon).',
                  },
                  {
                    key: 'public_binder_planner_enabled',
                    label: 'Binder / Page Planner',
                    description: 'Allow guests to plan binder spreads locally in their browser with zero server storage.',
                  },
                  {
                    key: 'public_trade_calculator_enabled',
                    label: 'Trade Value Calculator',
                    description: 'Allow guests to compare trades, calculate fairness, and export/share locally in their browser.',
                  },
                  {
                    key: 'public_logo_generator_enabled',
                    label: 'Binder Logo Generator',
                    description: 'Allow guests to design binder front cover emblems and exact-mm printable spine labels in their browser.',
                  },
                ].map(tool => {
                  const enabled = settings[tool.key] !== 'false'
                  return (
                    <SettingsRow key={tool.key} label={tool.label} description={tool.description}>
                      <Toggle
                        value={enabled}
                        onChange={async next => {
                          try {
                            await updateSettings({ [tool.key]: next ? 'true' : 'false' })
                            if (tool.key === 'public_scanner_enabled') {
                              queryClient.invalidateQueries({ queryKey: ['scanner-mode'] })
                              queryClient.invalidateQueries({ queryKey: ['public-scanner-status'] })
                            }
                            toast.success(`${tool.label} ${next ? 'enabled' : 'disabled'} for guests`)
                          } catch (error) {
                            toast.error(getApiErrorMessage(error, 'Could not update tool visibility'))
                          }
                        }}
                      />
                    </SettingsRow>
                  )
                })}
              </SettingsCard>
            </section>
          )}
          {/* ── 2. THEME ── */}
          <section className="space-y-1">
            <SectionHeader title={t('settings.sectionTheme')} />
            <SettingsCard>
              <div className="px-4 py-3.5">
                <p className="text-sm font-semibold text-text-primary mb-3">{t('settings.theme')}</p>
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                  {themes.map((th) => (
                    <button
                      key={th.id}
                      onClick={() => setTheme(th.id)}
                      className={`flex flex-col items-center gap-1.5 rounded-xl p-3 transition-all ${
                        theme === th.id
                          ? 'ring-2 ring-offset-1 ring-offset-transparent'
                          : 'hover:bg-bg-elevated'
                      }`}
                      style={{
                        background: theme === th.id ? `${th.color}15` : 'rgba(255,255,255,0.03)',
                        border: `1px solid ${theme === th.id ? `${th.color}50` : 'rgba(255,255,255,0.05)'}`,
                        ...(theme === th.id ? { ringColor: th.color } : {}),
                      }}
                    >
                      <span className="text-xl">{th.emoji}</span>
                      <span className="text-[10px] font-semibold text-text-secondary">{th.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </SettingsCard>
          </section>

          {/* ── 3. DARSTELLUNG ── */}
          <section className="space-y-1">
            <SectionHeader title={t('settings.sectionAppearance')} />
            <SettingsCard>
              <SettingsRow label={t('settings.currency')} description={currencyDescription}>
                <SelectControl
                  value={currentCurrency}
                  options={currencyOptions}
                  onChange={handleCurrencyChange}
                  disabled={!settingsLoaded || !currencyList.length}
                />
              </SettingsRow>
                <SettingsRow label="SLSP exchange rates" description="Prices show the midpoint of the converted bank buy and sell values. EUR is always shown alongside another currency. Yen uses Devízy because SLSP has no JPY cash rates. These choices apply to guests too.">
                <SelectControl value={settings.fx_rate_type || 'exchangeRate'} options={[
                  { value: 'exchangeRate', label: 'Devízy · non-cash' },
                  { value: 'banknoteRate', label: 'Valuty · cash' },
                ]} onChange={handleRateTypeChange} disabled={!settingsLoaded} />
              </SettingsRow>
              <SettingsRow
                label={t('settings.preferOwnCardPhotos')}
                description={t('settings.preferOwnCardPhotosDesc')}
              >
                <Toggle
                  value={preferOwnCardPhotos}
                  label={t('settings.preferOwnCardPhotos')}
                  onChange={handlePhotoPreferenceToggle}
                />
              </SettingsRow>
              <SettingsRow
                label={t('settings.deleteCardPhotos')}
                description={t('settings.deleteCardPhotosDesc')}
                last
              >
                <button
                  type="button"
                  onClick={handleDeleteCardPhotos}
                  disabled={cardPhotosDeleting}
                  className="btn-ghost flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-brand-red disabled:opacity-50"
                >
                  <Trash2 size={13} />
                  {cardPhotosDeleting ? t('common.deleting') : t('common.delete')}
                </button>
              </SettingsRow>
            </SettingsCard>
          </section>

          {/* Source & data */}
          <section className="space-y-1">
            <SectionHeader title={t('settings.sectionSources')} />
            <SettingsCard>
              <SettingsRow label={t('settings.dataSource')} description={t('settings.dataSourceDesc')}>
                <a
                  href="https://www.tcgcollector.com/"
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-semibold text-brand-red hover:opacity-80 transition-opacity"
                >
                  TCGCollector ↗
                </a>
              </SettingsRow>
              <SettingsRow label={t('settings.sourceCode')} description={t('settings.sourceCodeDesc')} last>
                <a
                  href="https://github.com/Git-Romer/pokecollector"
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-semibold text-brand-red hover:opacity-80 transition-opacity"
                >
                  Original source on GitHub ↗
                </a>
              </SettingsRow>
              <SettingsRow label="Card prices" description="Choose the preferred fetched RAW price source. PriceCharting provides graded estimates." last>
                <a href="https://www.tcgcollector.com/" target="_blank" rel="noreferrer" className="text-xs font-semibold text-brand-red">TCGCollector ↗</a>
              </SettingsRow>
            </SettingsCard>
          </section>
        </>
      )}

      {activeTab === 'scanner' && <ScannerSettingsPanel helpers={{ SettingsCard, SettingsRow, SectionHeader, Toggle }} />}

      {activeTab === 'schedules' && user?.role === 'admin' && <FetchSchedules />}

      {activeTab === 'sync' && (
        <>
          {user?.role === 'admin' && <CatalogueTransfer />}
          {user?.role === 'admin' && <SyncManager />}
          <button type="button" className="btn-ghost" onClick={() => setActiveTab('schedules')}>Edit background schedules</button>
          {/* ── 3. SYNCHRONISATION ── */}
          <section className="space-y-1">
            <SectionHeader title={t('settings.sectionSync')} />

            {/* Card 1: Full Sync */}
            <SettingsCard>
              <SettingsRow label={t('settings.syncSetsCards')} description={lastFullSyncDescription}>
                <button
                  onClick={() => syncMutation.mutate(currentTcgdexSyncLanguages)}
                  disabled={isRunning || !settingsLoaded}
                  className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity disabled:opacity-50"
                  style={{ background: 'rgba(227,0,11,0.15)', color: '#e3000b', border: '1px solid rgba(227,0,11,0.3)' }}
                >
                  {isRunning ? <PokeBallLoader size={20} /> : <RefreshCw size={13} />}
                  {isRunning ? t('settings.running') : t('settings.syncButton')}
                </button>
              </SettingsRow>
              {user?.role === 'admin' && (
                <SettingsRow label="Card data to download" description="Choose the languages to download and keep updated. Downloaded cards stay in the database even when their language is hidden below.">
                  <TcgdexLanguageControl
                    value={currentTcgdexSyncLanguages}
                    onChange={handleTcgdexSyncLanguagesChange}
                    onDownload={() => syncMutation.mutate(currentTcgdexSyncLanguages)}
                    disabled={isRunning || !settingsLoaded}
                    running={isRunning}
                    downloadLabel={t('settings.downloadSelectedCardLanguages')}
                    runningLabel={t('settings.running')}
                    selectedLabel={t('settings.tcgdexSyncLanguagesSelected')}
                    fallbackNote={t('settings.tcgdexSyncLanguagesFallbackNote')}
                  />
                </SettingsRow>
              )}
              {user?.role === 'admin' && <SettingsRow label="Card languages to display" description="Choose which card languages appear in searches, collections, Pokedex and card pickers. Hiding a language keeps its downloaded data and images. Enabling it again does not start a download.">
                <TcgdexLanguageControl value={currentDisplayLanguages} onChange={setSelectedDisplayLanguages} onDownload={() => displayLanguagesMutation.mutate()}
                  disabled={!settingsLoaded || displayLanguagesMutation.isPending} running={displayLanguagesMutation.isPending} checkboxAction="Show"
                  downloadLabel="Save displayed languages" runningLabel="Saving..." selectedLabel="display languages selected" fallbackNote="At least one display language must remain selected." />
              </SettingsRow>}
              {user?.role === 'admin' && (
                <>
                  <SettingsRow label={t('settings.digitalSets')} description={t('settings.digitalSetsDesc')}>
                    <Toggle
                      value={digitalSetsEnabled}
                      label={t('settings.digitalSets')}
                      onChange={(val) => handleAdminBooleanSettingToggle('tcgdex_digital_sets_enabled', val)}
                    />
                  </SettingsRow>
                  <SettingsRow label={t('settings.crossLanguagePriceFallback')} description={t('settings.crossLanguagePriceFallbackDesc')}>
                    <Toggle
                      value={crossLanguagePriceFallback}
                      label={t('settings.crossLanguagePriceFallback')}
                      onChange={(val) => handleAdminBooleanSettingToggle('cross_language_price_fallback', val)}
                    />
                  </SettingsRow>
                  <SettingsRow label={t('settings.crossLanguageImageFallback')} description={t('settings.crossLanguageImageFallbackDesc')}>
                    <Toggle
                      value={crossLanguageImageFallback}
                      label={t('settings.crossLanguageImageFallback')}
                      onChange={(val) => handleAdminBooleanSettingToggle('cross_language_image_fallback', val)}
                    />
                  </SettingsRow>
                </>
              )}
              {customMatches.length > 0 && (
                <SettingsRow label={t('migration.title')} description={`${customMatches.length} ${t('migration.pendingMatches')}`}>
                  <button
                    onClick={() => navigate('/migration')}
                    className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity"
                    style={{ background: 'rgba(245,200,66,0.15)', color: '#f5c842', border: '1px solid rgba(245,200,66,0.35)' }}
                  >
                    <Zap size={13} />
                    {t('migration.title')}
                  </button>
                </SettingsRow>
              )}

            </SettingsCard>

            {/* Card 2: Price Sync */}
            <SettingsCard>
              <SettingsRow label={t('settings.syncPricesOnly')} description={t('settings.syncPricesOnlyDesc')}>
                <button
                  onClick={() => allPriceSyncMutation.mutate()}
                  disabled={isRunning}
                  className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity disabled:opacity-50"
                  style={{ background: 'rgba(227,0,11,0.15)', color: '#e3000b', border: '1px solid rgba(227,0,11,0.3)' }}
                >
                  {isRunning ? <PokeBallLoader size={20} /> : <RefreshCw size={13} />}
                  {isRunning ? t('settings.running') : t('settings.syncButton')}
                </button>
              </SettingsRow>

            </SettingsCard>
          </section>

          {/* ── 5. DATEN ── */}
          <section className="space-y-1">
            <SectionHeader title={t('settings.sectionData')} />
            <SettingsCard>
              {user?.role === 'admin' && (
                <SettingsRow label={t('settings.debugMode')} description="Record feature requests, errors and timings, background sync progress, price/image work, catalogue transfers, backups, CSV exports, and scanner/browser actions. Credentials are redacted; request bodies and private photos are not logged. Detailed scanner image diagnostics have their own opt-in under Scanner.">
                  <div className="flex items-center gap-2 justify-end">
                    <button
                      onClick={handleDownloadDebugLog}
                      className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity"
                      style={{ background: 'rgba(255,255,255,0.07)', color: '#90a4ae', border: '1px solid rgba(255,255,255,0.1)' }}
                    >
                      <Download size={13} /> {t('settings.debugLogDownload')}
                    </button>
                    <Toggle value={debugModeEnabled} onChange={handleDebugModeToggle} label={t('settings.debugMode')} />
                  </div>
                </SettingsRow>
              )}
              <SettingsRow label={t('settings.clearImageCache')} description="Clear regenerable card/set images and Pokémon artwork. Uploaded card corrections, verified reverse holos, private photos, list covers, and image history are kept. Reload the page afterward to refresh thumbnails.">
                <button
                  aria-label={t('settings.clearImageCache')}
                  disabled={Boolean(dataAction)}
                  onClick={async () => {
                    const confirmed = await confirmDialog({
                      title: t('settings.clearImageCache'),
                      message: t('settings.clearImageCacheConfirm'),
                      confirmLabel: t('common.clear'),
                      destructive: true,
                    })
                    if (!confirmed) return
                    setDataAction('cache')
                    try {
                      await api.post('/backup/clear-image-cache')
                      await queryClient.invalidateQueries()
                      toast.success(t('settings.clearImageCacheSuccess'))
                    } catch {
                      toast.error(t('settings.clearImageCacheFailed'))
                    } finally {
                      setDataAction('')
                    }
                  }}
                  className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity"
                  style={{ background: 'rgba(239,68,68,0.12)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.25)' }}
                >
                  🗑️ {t('settings.clearImageCache')}
                </button>
              </SettingsRow>
              <SettingsRow label={t('settings.csvExport')} description="Download current Collections, Binders, Decks, and Graded Collection entries, including required, owned, and missing counts, grading details, and prices in the selected currency with EUR alongside.">
                <button
                  onClick={handleCsvExport}
                  disabled={Boolean(dataAction)}
                  className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity"
                  style={{ background: 'rgba(255,255,255,0.07)', color: '#90a4ae', border: '1px solid rgba(255,255,255,0.1)' }}
                >
                  <Download size={13} /> {t('settings.csvExport')}
                </button>
              </SettingsRow>
              <SettingsRow label={t('settings.backupDownload')} description={t('settings.backupDownloadDesc')}>
                  <button
                    onClick={handleBackupDownload}
                    disabled={Boolean(dataAction)}
                    className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity"
                    style={{ background: 'rgba(255,255,255,0.07)', color: '#90a4ae', border: '1px solid rgba(255,255,255,0.1)' }}
                  >
                    <Download size={13} /> {t('settings.backupDownload')}
                  </button>
              </SettingsRow>
              <SettingsRow label={t('settings.backupImport')} description={t('settings.backupImportDesc')} last>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={restoring}
                  className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-opacity disabled:opacity-50"
                  style={{ background: 'rgba(255,255,255,0.07)', color: '#90a4ae', border: '1px solid rgba(255,255,255,0.1)' }}
                >
                  <Upload size={13} /> {restoring ? t('settings.importing') : t('settings.backupImport')}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".sqlite3,.sqlite,.db"
                  className="hidden"
                  onChange={handleRestoreUpload}
                />
              </SettingsRow>
            </SettingsCard>
            {dataAction && <p role="status" className="px-1 text-xs text-text-muted">{dataAction === 'backup' ? 'Preparing full database backup…' : dataAction === 'csv' ? 'Preparing CSV export…' : 'Clearing regenerable images…'}</p>}
          </section>
        </>
      )}

      {activeTab === 'pricing' && user?.role === 'admin' && <PriceChartingSettings />}

      {activeTab === 'artwork' && user?.role === 'admin' && <VariantArtworkManager />}
      {activeTab === 'cart-history' && user?.role === 'admin' && <Suspense fallback={<LoadingIndicator label="Loading cart history" />}><SharedCartHistory /></Suspense>}

      {activeTab === 'notifications' && (
        <>
          {/* ── 4. BENACHRICHTIGUNGEN ── */}
          <section className="space-y-1">
            <SectionHeader title={t('settings.sectionNotifications')} />
            <SettingsCard>
              <SettingsRow
                label={t('settings.telegramBot')}
                description={t('settings.telegramBotDesc')}
              >
                {telegramStatus?.configured ? (
                  <span
                    className="text-xs font-bold px-2.5 py-1 rounded-full"
                    style={{ background: 'rgba(102,187,106,0.15)', color: '#66bb6a', border: '1px solid rgba(102,187,106,0.3)' }}
                  >
                    {t('settings.telegramConfigured')}
                  </span>
                ) : (
                  <span
                    className="text-xs font-bold px-2.5 py-1 rounded-full"
                    style={{ background: 'rgba(227,0,11,0.1)', color: '#e3000b', border: '1px solid rgba(227,0,11,0.25)' }}
                  >
                    {t('settings.telegramNotConfigured')}
                  </span>
                )}
              </SettingsRow>
              <SettingsRow label={t('settings.telegramBotToken')} description={t('settings.telegramBotTokenDesc')}>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    value={telegramBotToken}
                    onChange={e => { setTelegramBotToken(e.target.value); setTelegramBotTokenDirty(true) }}
                    placeholder="1234567890:AAF..."
                    className="input text-xs font-mono"
                    style={{ minWidth: 0, width: 180 }}
                  />
                  {telegramBotToken && !telegramBotTokenDirty && (
                    <span className="text-xs text-green flex-shrink-0">✅</span>
                  )}
                  {telegramBotTokenDirty && (
                    <button
                      onClick={async () => {
                        await saveSetting('telegram_bot_token', telegramBotToken)
                        setTelegramBotTokenDirty(false)
                        queryClient.invalidateQueries({ queryKey: ['setting', 'telegram_bot_token'] })
                        queryClient.invalidateQueries({ queryKey: ['telegram-status'] })
                        toast.success(t('settings.apiKeySaved'))
                      }}
                      className="btn-primary-sm flex-shrink-0"
                    >
                      {t('common.save')}
                    </button>
                  )}
                </div>
              </SettingsRow>
              <SettingsRow label={t('settings.telegramChatId')} description={t('settings.telegramChatIdDesc')}>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={telegramChatId}
                    onChange={e => { setTelegramChatId(e.target.value); setTelegramChatIdDirty(true) }}
                    placeholder="-100123456789"
                    className="input text-xs font-mono"
                    style={{ minWidth: 0, width: 140 }}
                  />
                  {telegramChatId && !telegramChatIdDirty && (
                    <span className="text-xs text-green flex-shrink-0">✅</span>
                  )}
                  {telegramChatIdDirty && (
                    <button
                      onClick={async () => {
                        await saveSetting('telegram_chat_id', telegramChatId)
                        setTelegramChatIdDirty(false)
                        queryClient.invalidateQueries({ queryKey: ['setting', 'telegram_chat_id'] })
                        queryClient.invalidateQueries({ queryKey: ['telegram-status'] })
                        toast.success(t('settings.apiKeySaved'))
                      }}
                      className="btn-primary-sm flex-shrink-0"
                    >
                      {t('common.save')}
                    </button>
                  )}
                </div>
              </SettingsRow>
              <SettingsRow
                label={t('settings.priceAlerts')}
                description={t('settings.priceAlertsDesc')}
              >
                <Toggle value={priceAlertsEnabled} onChange={handlePriceAlertsToggle} label={t('settings.priceAlerts')} />
              </SettingsRow>
              {priceAlertsEnabled && (
                <SettingsRow
                  label={t('settings.threshold')}
                  description={t('settings.thresholdDesc')}
                  last
                >
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      value={alertThreshold}
                      onChange={(e) => setAlertThreshold(e.target.value)}
                      onBlur={handleAlertThresholdBlur}
                      min="1"
                      max="100"
                      className="text-xs font-semibold text-text-primary rounded-lg px-3 py-1.5 outline-hidden focus-visible:ring-2 focus-visible:ring-brand-red/60 w-16 text-right"
                      style={{
                        background: 'rgba(255,255,255,0.07)',
                        border: '1px solid rgba(255,255,255,0.1)',
                      }}
                    />
                    <span className="text-xs text-text-muted">%</span>
                  </div>
                </SettingsRow>
              )}
              {!priceAlertsEnabled && <div style={{ height: 0 }} />}
            </SettingsCard>
          </section>
        </>
      )}

      {activeTab === 'account' && (
        <>
          <section className="space-y-1" aria-label={t('settings.sectionTrainer')}>
            <SectionHeader title={t('settings.sectionTrainer')} />
            <SettingsCard>
              <SettingsRow
                label={t('auth.chooseAvatar')}
                description={user?.username || 'Trainer'}
              >
                <button
                  type="button"
                  onClick={() => setShowAvatarPicker(true)}
                  aria-label={t('auth.chooseAvatar')}
                  className="flex items-center gap-3 rounded-2xl border border-border bg-bg-primary px-3 py-2 transition-colors hover:border-brand-red/50"
                >
                  <div className="flex h-16 w-16 items-center justify-center rounded-full border border-border bg-bg-card">
                    {user?.avatar_id ? (
                      <img
                        src={`https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/versions/generation-v/black-white/animated/${user.avatar_id}.gif`}
                        alt={`${user.username} avatar`}
                        className="h-12 w-12 pixelated"
                      />
                    ) : (
                      <User size={24} className="text-text-muted" />
                    )}
                  </div>
                  <span className="text-xs font-semibold text-text-primary">
                    {avatarMutation.isPending ? t('common.loading') : t('common.edit')}
                  </span>
                </button>
              </SettingsRow>
              <SettingsRow label={t('settings.username')} description={t('settings.usernameDesc')} last>
                {editingUsername ? (
                  <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); usernameInput.trim() && usernameMutation.mutate(usernameInput.trim()) }}>
                    <input
                      type="text"
                      aria-label={t('settings.username')}
                      autoComplete="username"
                      value={usernameInput}
                      onChange={(e) => setUsernameInput(e.target.value)}
                      className="w-32 rounded-lg border border-border bg-bg-primary px-2 py-1.5 text-xs text-text-primary outline-hidden focus:border-brand-red"
                      style={{ WebkitTextFillColor: "var(--color-text-primary)", WebkitBoxShadow: "0 0 0px 1000px var(--color-bg) inset" }}
                      autoFocus
                      required
                      minLength={2}
                      maxLength={32}
                    />
                    <button type="submit" aria-label="Save username" disabled={usernameMutation.isPending} className="rounded-lg bg-brand-red px-2 py-1.5 text-xs font-semibold text-white">
                      {usernameMutation.isPending ? '...' : '✓'}
                    </button>
                    <button type="button" aria-label="Cancel username change" onClick={() => setEditingUsername(false)} className="rounded-lg border border-border px-2 py-1.5 text-xs text-text-muted">
                      ✕
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    aria-label="Edit username"
                    onClick={() => { setUsernameInput(user?.username || ''); setEditingUsername(true) }}
                    className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-text-primary transition-colors hover:border-brand-red/50"
                  >
                    <Pencil size={12} />
                    {user?.username || 'Trainer'}
                  </button>
                )}
              </SettingsRow>

            </SettingsCard>
          </section>
          <AdminAccountTab t={t} />
        </>
      )}

      <AvatarPicker
        isOpen={showAvatarPicker}
        onClose={() => setShowAvatarPicker(false)}
        onSelect={handleAvatarSelect}
        currentAvatarId={user?.avatar_id ?? null}
      />
    </div>
  )
}

function AdminAccountTab({ t }) {
  const [currentPw, setCurrentPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [confirmPw, setConfirmPw] = useState('')
  const passwordsMatch = newPw === confirmPw
  const changePwMut = useMutation({
    mutationFn: (data) => changePassword(data),
    onSuccess: () => { toast.success(t('settings.users.passwordChanged')); setCurrentPw(''); setNewPw(''); setConfirmPw('') },
    onError: (e) => toast.error(getApiErrorMessage(e, t('common.error'))),
  })

  return (
    <>
      <section className="space-y-1">
        <SectionHeader title={t('settings.users.changePassword')} />
        <SettingsCard>
          <div className="px-4 py-3 space-y-3">
            <input type="password" autoComplete="current-password" aria-label={t('settings.users.currentPassword')} placeholder={t('settings.users.currentPassword')} value={currentPw} onChange={(e) => setCurrentPw(e.target.value)} className="input w-full" />
            <input type="password" autoComplete="new-password" aria-label={t('settings.users.newPassword')} placeholder={t('settings.users.newPassword')} value={newPw} onChange={(e) => setNewPw(e.target.value)} className="input w-full" />
            <input type="password" autoComplete="new-password" aria-label={t('settings.users.confirmPassword')} placeholder={t('settings.users.confirmPassword')} value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} className="input w-full" />
            {confirmPw && !passwordsMatch && <p role="alert" className="text-xs text-brand-red">{t('settings.users.passwordsDoNotMatch')}</p>}
            <p className="text-xs text-text-muted">Use at least 12 characters and at most 72 UTF-8 bytes.</p>
            <button onClick={() => changePwMut.mutate({ current_password: currentPw, new_password: newPw, confirm_password: confirmPw })} disabled={!currentPw || newPw.length < 12 || new TextEncoder().encode(newPw).length > 72 || !passwordsMatch || changePwMut.isPending} className="btn-primary text-sm">
              {t('settings.users.changePassword')}
            </button>
          </div>
        </SettingsCard>
      </section>

    </>
  )
}

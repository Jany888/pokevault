import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ArrowLeftRight,
  ArrowRightLeft,
  Camera,
  ClipboardList,
  Copy,
  Download,
  Image as ImageIcon,
  Minus,
  Percent,
  Plus,
  QrCode,
  RotateCcw,
  Save,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Wallet,
} from 'lucide-react'
import toast from 'react-hot-toast'
import QRCode from 'qrcode'
import {
  createTrade,
  getApiErrorMessage,
  getCollection,
  quoteShoppingCart,
  recognizeCardPublic,
  resolveProxyDecklist,
  searchProxyCards,
} from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { useShoppingCart } from '../contexts/ShoppingCartContext'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { resolveChecklistImageUrl } from '../utils/imageUrl'
import { isSupportedScannerImage, SCANNER_IMAGE_ACCEPT } from '../utils/scannerImages'
import { triggerFileDownload } from '../utils/binderLocalStore'
import {
  computeTradeItemUnitValue,
  computeTradeTotals,
  createDefaultTradeState,
  decodeStatelessTradeShare,
  DEFAULT_CONDITION_MULTIPLIERS,
  downloadTradeReceiptPng,
  encodeStatelessTradeShare,
  formatTradeTextSummary,
  loadTradeCalculatorState,
  normalizeTradeItem,
  parseTradeFile,
  saveTradeCalculatorState,
  serializeTradeFile,
  TRADE_CONDITIONS,
} from '../utils/tradeCalculator'
import AvailabilityHint from '../components/card-system/AvailabilityHint'
import ConditionBadge from '../components/shops/ConditionBadge'
import PublicToolDisabledNotice from '../components/tools/PublicToolDisabledNotice'
import WebcamCapture from '../components/WebcamCapture'
import Checkbox from '../components/ui/Checkbox'
import LoadingIndicator from '../components/ui/LoadingIndicator'
import Modal from '../components/ui/Modal'

const VENDOR_PRESETS = [
  { pct: 70, label: '70% Cash' },
  { pct: 80, label: '80% Credit' },
  { pct: 85, label: '85%' },
  { pct: 90, label: '90%' },
]

const CONDITION_TO_ADMIN_TRADE = {
  MT: 'Mint',
  NM: 'NM',
  EX: 'LP',
  GD: 'MP',
  LP: 'LP',
  PL: 'HP',
  PO: 'HP',
}

function readSharedTradeFromUrl() {
  try {
    const hash = window.location.hash || ''
    const hashMatch = hash.match(/(?:^|[#&?])trade=([A-Za-z0-9_-]+)/)
    if (hashMatch) return decodeStatelessTradeShare(hashMatch[1])
    const params = new URLSearchParams(window.location.search)
    const queryVal = params.get('trade')
    if (queryVal) return decodeStatelessTradeShare(queryVal)
  } catch {
    // Ignore malformed hash/query.
  }
  return null
}

function buildShareUrl(state) {
  const encoded = encodeStatelessTradeShare(state)
  const base = `${window.location.origin}${window.location.pathname}`
  return `${base}#trade=${encoded}`
}

export default function TradeCalculatorPage() {
  const { user } = useAuth()
  const { settings } = useSettings()
  if (!user && settings.public_trade_calculator_enabled === 'false') {
    return <PublicToolDisabledNotice title="Trade Value Calculator" />
  }
  return <TradeCalculatorPageInner />
}

function TradeCalculatorPageInner() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'
  const { settings, currency, formatCataloguePrice, convertDisplayToEur } = useSettings()
  const cart = useShoppingCart()
  const confirm = useConfirmDialog()
  const importFileRef = useRef(null)

  const [state, setState] = useState(() => readSharedTradeFromUrl() || loadTradeCalculatorState())
  const [loadedFromShare] = useState(() => Boolean(readSharedTradeFromUrl()))
  const [mobileSide, setMobileSide] = useState('mySide')

  // Modals
  const [pickerSide, setPickerSide] = useState(null) // 'mySide' | 'theirSide' | null
  const [pickerTab, setPickerTab] = useState('search') // 'search' | 'scan' | 'paste' | 'custom'
  const [conditionsModalOpen, setConditionsModalOpen] = useState(false)
  const [shareModalOpen, setShareModalOpen] = useState(false)
  const [shareQrUrl, setShareQrUrl] = useState('')
  const [exportingPng, setExportingPng] = useState(false)

  useEffect(() => {
    saveTradeCalculatorState(state)
  }, [state])

  useEffect(() => {
    if (loadedFromShare) {
      toast.success('Loaded shared trade from link (saved locally in your browser)')
    }
  }, [loadedFromShare])

  const formatAmount = useCallback(
    amount => formatCataloguePrice(amount, currency),
    [formatCataloguePrice, currency],
  )

  const totals = useMemo(() => computeTradeTotals(state), [state])
  const shareUrl = useMemo(() => (shareModalOpen ? buildShareUrl(state) : ''), [shareModalOpen, state])

  useEffect(() => {
    if (!shareModalOpen || !shareUrl) return
    let cancelled = false
    QRCode.toDataURL(shareUrl, { width: 240, margin: 2 })
      .then(url => { if (!cancelled) setShareQrUrl(url) })
      .catch(() => { if (!cancelled) setShareQrUrl('') })
    return () => { cancelled = true }
  }, [shareModalOpen, shareUrl])

  const addItemsToSide = useCallback((side, incomingItems) => {
    const normalized = (incomingItems || []).map((item, idx) => normalizeTradeItem(item, idx)).filter(Boolean)
    if (!normalized.length) return
    setState(prev => ({
      ...prev,
      [side]: [...prev[side], ...normalized],
    }))
  }, [])

  const updateSideItem = useCallback((side, itemId, patch) => {
    setState(prev => ({
      ...prev,
      [side]: prev[side].map(item => (item.id === itemId ? { ...item, ...patch } : item)),
    }))
  }, [])

  const removeSideItem = useCallback((side, itemId) => {
    setState(prev => ({
      ...prev,
      [side]: prev[side].filter(item => item.id !== itemId),
    }))
  }, [])

  const handleSwapSides = () => {
    setState(prev => ({
      ...prev,
      mySide: prev.theirSide,
      theirSide: prev.mySide,
    }))
    toast.success('Swapped My Side and Their Side')
  }

  const handleAddCashRow = (side, initialAmount = 0) => {
    addItemsToSide(side, [{
      kind: 'cash',
      name: 'Cash',
      cash_amount: Math.max(0, Number(initialAmount) || 0),
    }])
  }

  const handleClearAll = async () => {
    if (!state.mySide.length && !state.theirSide.length) return
    const ok = await confirm({
      title: 'Clear trade calculator?',
      message: 'Remove all items from both sides of your local trade calculation?',
      confirmLabel: 'Clear both sides',
      destructive: true,
    })
    if (!ok) return
    setState(prev => ({ ...createDefaultTradeState(), conditionMultipliers: prev.conditionMultipliers }))
  }

  const handleImportCart = async side => {
    const cartItems = cart?.items || []
    if (!cartItems.length) {
      toast('Your Shopping Cart is currently empty')
      return
    }
    try {
      const quoted = await quoteShoppingCart(cartItems, 100)
      const rows = (quoted?.items || []).map(row => ({
        kind: 'card',
        card_id: row.card_id || row.card?.id,
        name: row.card?.name || row.card_id || 'Card',
        set_name: row.card?.set_ref?.name || row.card?.set_id || '',
        number: row.card?.number || '',
        variant_key: row.variant_key || 'normal',
        variant: row.variant || 'Normal',
        grade: row.kind === 'graded' ? [row.company, row.grade].filter(Boolean).join(' ') : '',
        lang: row.card?.lang || 'en',
        image: row.image_url || resolveChecklistImageUrl(row),
        condition: 'NM',
        quantity: Number(row.quantity) || 1,
        base_price: row.price_quote?.amount ?? null,
        manual_price: null,
        shop_availability: row.shop_availability || [],
      }))
      addItemsToSide(side, rows)
      toast.success(`Imported ${rows.length} item${rows.length === 1 ? '' : 's'} from Shopping Cart`)
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Could not quote Shopping Cart items'))
    }
  }

  const handleExportJson = () => {
    const json = serializeTradeFile(state)
    const slug = String(state.title || 'trade').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'trade'
    triggerFileDownload(json, `${slug}.pokevault-trade.json`)
    toast.success('Exported .pokevault-trade.json')
  }

  const handleImportJson = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const imported = parseTradeFile(text)
      setState(imported)
      toast.success(`Imported "${imported.title}"`)
    } catch (error) {
      toast.error(error?.message || 'Could not import trade file')
    }
  }

  const handleCopySummary = async () => {
    const text = formatTradeTextSummary(state, totals, formatAmount)
    try {
      await navigator.clipboard.writeText(text)
      toast.success('Copied trade summary to clipboard')
    } catch {
      toast.error('Clipboard access unavailable')
    }
  }

  const handleDownloadPng = async () => {
    setExportingPng(true)
    try {
      await downloadTradeReceiptPng({ state, totals, formatAmount })
      toast.success('Downloaded PNG trade receipt')
    } catch (error) {
      toast.error(error?.message || 'Could not generate PNG receipt')
    } finally {
      setExportingPng(false)
    }
  }

  const saveAdminTradeMutation = useMutation({
    mutationFn: async () => {
      const colResp = await getCollection()
      const collectionRows = Array.isArray(colResp?.data) ? colResp.data : Array.isArray(colResp) ? colResp : []
      const outgoing = []
      const unownedNotes = []
      let outgoingCash = 0
      let incomingCash = 0

      for (const item of state.mySide) {
        if (item.kind === 'cash') {
          outgoingCash += Number(item.cash_amount) || 0
          continue
        }
        const { value } = computeTradeItemUnitValue(item, state.conditionMultipliers)
        const effectiveUnit = state.vendorMode ? value * (state.vendorPercent / 100) : value
        const eurUnit = convertDisplayToEur(effectiveUnit) ?? effectiveUnit
        const matchCol = item.card_id
          ? collectionRows.find(row => row.card_id === item.card_id && Number(row.quantity || 0) >= item.quantity)
            || collectionRows.find(row => row.card_id === item.card_id)
          : null
        if (matchCol) {
          outgoing.push({
            collection_item_id: matchCol.id,
            quantity: Math.min(item.quantity, Math.max(1, Number(matchCol.quantity || 1))),
            value_per_card: Math.round(eurUnit * 100) / 100,
            variant: item.variant || 'Normal',
            condition: CONDITION_TO_ADMIN_TRADE[item.condition] || 'NM',
            lang: item.lang || 'en',
          })
        } else {
          unownedNotes.push(`Gave (not in collection): ${item.quantity}x ${item.name} (${formatAmount(effectiveUnit)})`)
        }
      }

      const incoming = []
      for (const item of state.theirSide) {
        if (item.kind === 'cash') {
          incomingCash += Number(item.cash_amount) || 0
          continue
        }
        const { value } = computeTradeItemUnitValue(item, state.conditionMultipliers)
        const eurUnit = convertDisplayToEur(value) ?? value
        if (item.card_id) {
          incoming.push({
            card_id: item.card_id,
            quantity: item.quantity,
            value_per_card: Math.round(eurUnit * 100) / 100,
            variant: item.variant || 'Normal',
            condition: CONDITION_TO_ADMIN_TRADE[item.condition] || 'NM',
            lang: item.lang || 'en',
          })
        } else {
          unownedNotes.push(`Received (custom): ${item.quantity}x ${item.name} (${formatAmount(value)})`)
        }
      }

      const outgoingCashEur = Math.round(((convertDisplayToEur(outgoingCash) ?? outgoingCash) || 0) * 100) / 100
      const incomingCashEur = Math.round(((convertDisplayToEur(incomingCash) ?? incomingCash) || 0) * 100) / 100

      if (!outgoing.length && !incoming.length && outgoingCashEur <= 0 && incomingCashEur <= 0) {
        throw new Error('Add at least one catalogue card or cash amount before saving to Trades log.')
      }

      const noteLines = [
        state.vendorMode ? `Vendor Trade-In Mode (${state.vendorPercent}%)` : null,
        ...unownedNotes,
      ].filter(Boolean)

      return createTrade({
        partner_name: state.title || 'Trade Calculator',
        trade_date: new Date().toISOString().slice(0, 10),
        notes: noteLines.join('\n') || null,
        outgoing_cash: outgoingCashEur,
        incoming_cash: incomingCashEur,
        outgoing,
        incoming,
      })
    },
    onSuccess: () => {
      toast.success('Saved trade to your Trades log')
      navigate('/trades')
    },
    onError: error => toast.error(getApiErrorMessage(error, 'Could not save trade')),
  })

  const fairnessMeta = {
    empty: { label: 'Add items to compare', color: 'text-text-muted', barColor: 'bg-border' },
    missing: { label: `${totals.missingPriceCount} unpriced item${totals.missingPriceCount === 1 ? '' : 's'}`, color: 'text-yellow', barColor: 'bg-yellow' },
    gain: { label: 'In your favor', color: 'text-green', barColor: 'bg-green' },
    fair: { label: 'Fair trade', color: 'text-green', barColor: 'bg-green' },
    close: { label: 'Slightly below value', color: 'text-yellow', barColor: 'bg-yellow' },
    lose: { label: 'In their favor', color: 'text-brand-red-light', barColor: 'bg-brand-red' },
  }[totals.fairness]

  const totalCombined = totals.my.effectiveTotal + totals.their.effectiveTotal
  const myBarPct = totalCombined > 0 ? Math.round((totals.my.effectiveTotal / totalCombined) * 100) : 50

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 px-4 pb-16 pt-4 sm:px-6">
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="flex items-center gap-2 text-xl font-black tracking-tight text-text-primary sm:text-2xl">
              <ArrowRightLeft size={22} className="text-brand-red" aria-hidden="true" />
              Trade Value Calculator
            </h1>
            <span className="rounded-full border border-border bg-bg-elevated px-2.5 py-0.5 text-[11px] font-semibold text-text-secondary">
              Saved locally in browser · zero server storage
            </span>
          </div>
          <p className="text-xs text-text-secondary">
            Compare cards, conditions, cash, and vendor trade-in percentages live. Export .pokevault-trade.json, copy a text summary, download a PNG receipt, or share a stateless QR link.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <input ref={importFileRef} type="file" accept=".json,application/json" className="hidden" onChange={handleImportJson} />
          <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" onClick={() => importFileRef.current?.click()}>
            <Upload size={13} aria-hidden="true" /> Import
          </button>
          <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" onClick={handleExportJson} disabled={!totals.hasItems}>
            <Download size={13} aria-hidden="true" /> Export .json
          </button>
          <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" onClick={handleCopySummary} disabled={!totals.hasItems}>
            <Copy size={13} aria-hidden="true" /> Copy text
          </button>
          <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" onClick={() => setShareModalOpen(true)} disabled={!totals.hasItems}>
            <QrCode size={13} aria-hidden="true" /> Share QR
          </button>
          <button type="button" className="btn-secondary px-2.5 py-1.5 text-xs" onClick={handleDownloadPng} disabled={!totals.hasItems || exportingPng}>
            <ImageIcon size={13} aria-hidden="true" /> {exportingPng ? 'Rendering…' : 'PNG receipt'}
          </button>
          {isAdmin && (
            <button
              type="button"
              className="btn-primary px-2.5 py-1.5 text-xs"
              disabled={!totals.hasItems || saveAdminTradeMutation.isPending}
              onClick={() => saveAdminTradeMutation.mutate()}
              title="Commit this calculation to your admin Trades history"
            >
              <Save size={13} aria-hidden="true" /> {saveAdminTradeMutation.isPending ? 'Saving…' : 'Save to Trades log'}
            </button>
          )}
        </div>
      </header>

      {/* Trade Controls + Fairness Bar */}
      <section aria-label="Trade fairness and settings" className="rounded-2xl border border-border bg-bg-card p-4 space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2 min-w-0 lg:flex-1">
            <input
              type="text"
              aria-label="Trade title or partner name"
              className="input w-full sm:max-w-xs py-1.5 text-xs font-semibold"
              placeholder="Trade title / partner name…"
              value={state.title}
              onChange={event => setState(prev => ({ ...prev, title: event.target.value }))}
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" className="btn-ghost shrink-0 whitespace-nowrap px-2.5 py-1.5 text-xs" onClick={handleSwapSides} disabled={!totals.hasItems}>
                <ArrowLeftRight size={13} aria-hidden="true" /> Swap sides
              </button>
              <button type="button" className="btn-ghost shrink-0 whitespace-nowrap px-2.5 py-1.5 text-xs" onClick={() => setConditionsModalOpen(true)}>
                <SlidersHorizontal size={13} aria-hidden="true" /> Condition %
              </button>
              <button type="button" className="btn-ghost shrink-0 whitespace-nowrap px-2.5 py-1.5 text-xs text-brand-red" onClick={handleClearAll} disabled={!totals.hasItems}>
                <RotateCcw size={13} aria-hidden="true" /> Reset
              </button>
            </div>
          </div>

          {/* Vendor Trade-In Mode */}
          <div className="flex w-full flex-wrap items-center gap-2 rounded-xl border border-border bg-bg-elevated/50 px-3 py-2 lg:w-auto lg:py-1.5">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-text-primary">
              <Checkbox
                checked={state.vendorMode}
                onChange={event => setState(prev => ({ ...prev, vendorMode: event.target.checked }))}
              />
              <Percent size={13} className="text-yellow" aria-hidden="true" />
              <span>Vendor / Trade-In Mode</span>
            </label>
            {state.vendorMode && (
              <div className="flex flex-wrap items-center gap-1">
                {VENDOR_PRESETS.map(preset => (
                  <button
                    key={preset.pct}
                    type="button"
                    onClick={() => setState(prev => ({ ...prev, vendorPercent: preset.pct }))}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                      state.vendorPercent === preset.pct
                        ? 'bg-brand-red text-white'
                        : 'bg-bg-card text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
                <label className="inline-flex items-center gap-1 text-[11px] text-text-muted ml-1">
                  <input
                    type="number"
                    min="1"
                    max="150"
                    aria-label="Custom trade-in percentage"
                    className="input w-16 py-0.5 text-center text-xs tabular-nums"
                    value={state.vendorPercent}
                    onChange={event => {
                      const val = Number(event.target.value)
                      if (Number.isFinite(val)) setState(prev => ({ ...prev, vendorPercent: Math.max(1, Math.min(150, val)) }))
                    }}
                  />
                  %
                </label>
              </div>
            )}
          </div>
        </div>

        {/* Live Fairness Meter */}
        <div className="rounded-xl border border-border/80 bg-bg-elevated/40 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-[10px] font-black uppercase tracking-[0.18em] text-text-muted">Trade Fairness Meter</p>
              <div className="flex flex-wrap items-baseline gap-2">
                <span className={`text-base font-black ${fairnessMeta.color}`}>{fairnessMeta.label}</span>
                {totals.hasItems && totals.missingPriceCount === 0 && (
                  <span className={`text-xs font-extrabold tabular-nums ${totals.delta >= 0 ? 'text-green' : 'text-brand-red-light'}`}>
                    {totals.delta >= 0 ? '+' : ''}{formatAmount(totals.delta)} ({totals.delta >= 0 ? '+' : ''}{totals.deltaPct}%)
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs">
              <div className="text-right">
                <p className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
                  My Side {state.vendorMode ? `(${state.vendorPercent}%)` : ''}
                </p>
                <p className="text-base font-black tabular-nums text-text-primary">{formatAmount(totals.my.effectiveTotal)}</p>
                {state.vendorMode && totals.my.cardsRawTotal > 0 && (
                  <p className="text-[10px] text-text-muted">Market: {formatAmount(totals.my.cardsRawTotal + totals.my.cashTotal)}</p>
                )}
              </div>
              <div className="text-right">
                <p className="text-[10px] font-bold uppercase tracking-wider text-text-muted">Their Side</p>
                <p className="text-base font-black tabular-nums text-text-primary">{formatAmount(totals.their.effectiveTotal)}</p>
              </div>
            </div>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-bg-card" role="presentation">
            <div className="flex h-full w-full">
              <div className="h-full bg-brand-red/80 transition-all" style={{ width: `${myBarPct}%` }} />
              <div className="h-full bg-green/80 transition-all" style={{ width: `${100 - myBarPct}%` }} />
            </div>
          </div>

          {totals.hasItems && totals.cashToBalance.side !== 'balanced' && totals.missingPriceCount === 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs">
              <span className="text-text-secondary">
                <strong className="text-text-primary">Cash needed to balance:</strong>{' '}
                {formatAmount(totals.cashToBalance.amount)} on{' '}
                <strong>{totals.cashToBalance.side === 'my' ? 'My Side (Giving)' : 'Their Side (Receiving)'}</strong>
              </span>
              <button
                type="button"
                className="btn-ghost px-2.5 py-1 text-[11px]"
                onClick={() => handleAddCashRow(totals.cashToBalance.side === 'my' ? 'mySide' : 'theirSide', totals.cashToBalance.amount)}
              >
                <Wallet size={12} aria-hidden="true" /> + Add {formatAmount(totals.cashToBalance.amount)} cash to {totals.cashToBalance.side === 'my' ? 'My Side' : 'Their Side'}
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Mobile side switcher */}
      <div className="grid grid-cols-2 gap-2 lg:hidden" role="tablist" aria-label="Trade side tabs">
        {[
          ['mySide', `My Side (${totals.my.cardCount})`, formatAmount(totals.my.effectiveTotal)],
          ['theirSide', `Their Side (${totals.their.cardCount})`, formatAmount(totals.their.effectiveTotal)],
        ].map(([key, label, totalText]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={mobileSide === key}
            onClick={() => setMobileSide(key)}
            className={`rounded-xl border px-3 py-2 text-left transition-colors ${
              mobileSide === key
                ? 'border-brand-red bg-brand-red/15 text-text-primary'
                : 'border-border bg-bg-card text-text-secondary'
            }`}
          >
            <span className="block text-xs font-bold">{label}</span>
            <span className="block text-xs font-extrabold tabular-nums text-gold">{totalText}</span>
          </button>
        ))}
      </div>

      {/* Two-Column Trade Sides */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {[
          { key: 'mySide', title: 'My Side (Giving)', accent: 'border-brand-red/40', sideTotals: totals.my, showVendorNote: state.vendorMode },
          { key: 'theirSide', title: 'Their Side (Receiving)', accent: 'border-green/40', sideTotals: totals.their, showVendorNote: false },
        ].map(({ key, title, accent, sideTotals, showVendorNote }) => (
          <section
            key={key}
            aria-label={title}
            className={`rounded-2xl border bg-bg-card p-4 space-y-3 ${accent} ${mobileSide !== key ? 'hidden lg:block' : ''}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <div>
                <h2 className="text-sm font-black text-text-primary">{title}</h2>
                <p className="text-[11px] text-text-secondary">
                  {sideTotals.cardCount} card{sideTotals.cardCount === 1 ? '' : 's'}
                  {sideTotals.cashTotal > 0 ? ` + ${formatAmount(sideTotals.cashTotal)} cash` : ''}
                  {showVendorNote ? ` · Cards valued at ${state.vendorPercent}%` : ''}
                </p>
              </div>
              <p className="text-lg font-black tabular-nums text-gold">{formatAmount(sideTotals.effectiveTotal)}</p>
            </div>

            {/* Quick-add buttons */}
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                className="btn-primary px-2.5 py-1.5 text-xs"
                onClick={() => { setPickerSide(key); setPickerTab('search') }}
              >
                <Search size={13} aria-hidden="true" /> Search cards
              </button>
              {settings.public_scanner_enabled !== 'false' && (
                <button
                  type="button"
                  className="btn-secondary px-2.5 py-1.5 text-xs"
                  onClick={() => { setPickerSide(key); setPickerTab('scan') }}
                >
                  <Camera size={13} aria-hidden="true" /> Scan
                </button>
              )}
              <button
                type="button"
                className="btn-secondary px-2.5 py-1.5 text-xs"
                onClick={() => { setPickerSide(key); setPickerTab('paste') }}
              >
                <ClipboardList size={13} aria-hidden="true" /> Paste list
              </button>
              <button
                type="button"
                className="btn-secondary px-2.5 py-1.5 text-xs"
                onClick={() => handleImportCart(key)}
              >
                <ShoppingCart size={13} aria-hidden="true" /> From cart
              </button>
              <button
                type="button"
                className="btn-ghost border border-border px-2.5 py-1.5 text-xs"
                onClick={() => { setPickerSide(key); setPickerTab('custom') }}
              >
                <Sparkles size={13} aria-hidden="true" /> Custom / Slab
              </button>
              <button
                type="button"
                className="btn-ghost border border-border px-2.5 py-1.5 text-xs"
                onClick={() => handleAddCashRow(key, 0)}
              >
                <Wallet size={13} aria-hidden="true" /> + Cash
              </button>
            </div>

            {/* Item list */}
            {state[key].length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-bg-elevated/25 p-6 text-center text-xs text-text-muted">
                No items on {title.toLowerCase()} yet. Use Search, Scan, Paste list, Cart, Custom item, or Cash above.
              </div>
            ) : (
              <ul className="space-y-2">
                {state[key].map(item => {
                  const { value: unitVal, missingPrice } = computeTradeItemUnitValue(item, state.conditionMultipliers)
                  const lineTotal = item.kind === 'cash' ? item.cash_amount : unitVal * item.quantity
                  const condPct = state.conditionMultipliers[item.condition] ?? 100
                  return (
                    <li
                      key={item.id}
                      className="flex flex-wrap items-center gap-2.5 rounded-xl border border-border bg-bg-elevated/40 p-2.5"
                    >
                      {item.kind === 'cash' ? (
                        <>
                          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-green/15 text-green">
                            <Wallet size={18} aria-hidden="true" />
                          </span>
                          <div className="min-w-0 flex-1 space-y-1">
                            <input
                              type="text"
                              aria-label="Cash label"
                              className="input h-7 w-full max-w-[10rem] py-0 text-xs font-semibold"
                              value={item.name}
                              onChange={event => updateSideItem(key, item.id, { name: event.target.value })}
                            />
                            <p className="text-[10px] text-text-muted">Cash adjustment (always 100%)</p>
                          </div>
                          <label className="inline-flex items-center gap-1 text-xs">
                            <span className="text-text-muted">{currency}</span>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              aria-label="Cash amount"
                              className="input h-8 w-24 py-0 text-right text-xs font-bold tabular-nums"
                              value={item.cash_amount}
                              onChange={event => updateSideItem(key, item.id, { cash_amount: Math.max(0, Number(event.target.value) || 0) })}
                            />
                          </label>
                          <button
                            type="button"
                            aria-label="Remove cash item"
                            className="btn-ghost p-1.5 text-text-muted hover:text-brand-red"
                            onClick={() => removeSideItem(key, item.id)}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </>
                      ) : (
                        <>
                          <img
                            src={item.image || '/pokeball.svg'}
                            alt={item.name}
                            className="h-14 w-10 shrink-0 rounded-md border border-border bg-bg-card object-contain"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-xs font-bold text-text-primary">{item.name}</span>
                              {item.grade && (
                                <span className="rounded bg-yellow/20 px-1.5 py-0.5 text-[10px] font-bold text-yellow">{item.grade}</span>
                              )}
                              {item.shop_availability?.length > 0 && (
                                <AvailabilityHint shopSources={item.shop_availability} cardName={item.name} />
                              )}
                            </div>
                            <p className="truncate text-[10px] text-text-muted">
                              {[item.set_name, item.number ? `#${item.number}` : '', item.variant].filter(Boolean).join(' · ') || 'Custom item'}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              <select
                                aria-label={`Condition for ${item.name}`}
                                className="select h-7 w-auto py-0 pl-2 pr-6 text-[11px]"
                                value={item.condition}
                                onChange={event => updateSideItem(key, item.id, { condition: event.target.value })}
                              >
                                {TRADE_CONDITIONS.map(cond => (
                                  <option key={cond.code} value={cond.code}>
                                    {cond.code} ({state.conditionMultipliers[cond.code]}%)
                                  </option>
                                ))}
                              </select>
                              <ConditionBadge code={item.condition} compact />
                              <div className="inline-flex items-center rounded-lg border border-border bg-bg-card">
                                <button
                                  type="button"
                                  aria-label="Decrease quantity"
                                  className="px-1.5 py-0.5 text-xs hover:text-brand-red"
                                  onClick={() => updateSideItem(key, item.id, { quantity: Math.max(1, item.quantity - 1) })}
                                >
                                  <Minus size={11} />
                                </button>
                                <span className="px-1.5 text-[11px] font-bold tabular-nums">{item.quantity}</span>
                                <button
                                  type="button"
                                  aria-label="Increase quantity"
                                  className="px-1.5 py-0.5 text-xs hover:text-green"
                                  onClick={() => updateSideItem(key, item.id, { quantity: Math.min(999, item.quantity + 1) })}
                                >
                                  <Plus size={11} />
                                </button>
                              </div>
                            </div>
                          </div>

                          {/* Price column */}
                          <div className="flex flex-col items-end gap-1">
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                aria-label={`Unit price override for ${item.name}`}
                                placeholder={item.base_price != null ? unitVal.toFixed(2) : 'Price'}
                                className="input h-7 w-20 py-0 text-right text-xs font-bold tabular-nums"
                                value={item.manual_price != null ? item.manual_price : ''}
                                onChange={event => {
                                  const raw = event.target.value
                                  updateSideItem(key, item.id, {
                                    manual_price: raw === '' ? null : Math.max(0, Number(raw) || 0),
                                  })
                                }}
                              />
                              <button
                                type="button"
                                aria-label={`Remove ${item.name}`}
                                className="btn-ghost p-1 text-text-muted hover:text-brand-red"
                                onClick={() => removeSideItem(key, item.id)}
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            </div>
                            <span className={`text-[11px] font-extrabold tabular-nums ${missingPrice ? 'text-yellow' : 'text-green'}`}>
                              {missingPrice ? 'Enter price' : formatAmount(lineTotal)}
                            </span>
                            {item.base_price != null && item.manual_price == null && condPct !== 100 && (
                              <span className="text-[9px] text-text-muted">NM {formatAmount(item.base_price)} × {condPct}%</span>
                            )}
                          </div>
                        </>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        ))}
      </div>

      {/* Add Card / Scan / Paste / Custom Modal */}
      {pickerSide && (
        <TradeItemPickerModal
          side={pickerSide}
          activeTab={pickerTab}
          onChangeTab={setPickerTab}
          currency={currency}
          formatAmount={formatAmount}
          scannerEnabled={settings.public_scanner_enabled !== 'false'}
          onAddItems={items => {
            addItemsToSide(pickerSide, items)
          }}
          onClose={() => setPickerSide(null)}
        />
      )}

      {/* Condition Multiplier Presets Modal */}
      {conditionsModalOpen && (
        <Modal isOpen title="Condition Value Multipliers" onClose={() => setConditionsModalOpen(false)} size="sm">
          <div className="space-y-3">
            <p className="text-xs text-text-secondary">
              Adjust how each Cardmarket condition scales a card&apos;s base NM market price. Manual price overrides on individual rows always take priority.
            </p>
            <div className="space-y-2">
              {TRADE_CONDITIONS.map(cond => (
                <div key={cond.code} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-bg-elevated/40 px-3 py-2">
                  <div className="flex items-center gap-2">
                    <ConditionBadge code={cond.code} />
                    <span className="text-xs font-semibold text-text-primary">{cond.label}</span>
                  </div>
                  <label className="inline-flex items-center gap-1 text-xs">
                    <input
                      type="number"
                      min="0"
                      max="200"
                      className="input h-7 w-16 py-0 text-right text-xs font-bold tabular-nums"
                      value={state.conditionMultipliers[cond.code]}
                      onChange={event => {
                        const val = Math.max(0, Math.min(200, Math.round(Number(event.target.value) || 0)))
                        setState(prev => ({
                          ...prev,
                          conditionMultipliers: { ...prev.conditionMultipliers, [cond.code]: val },
                        }))
                      }}
                    />
                    <span className="text-text-muted">%</span>
                  </label>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() => setState(prev => ({ ...prev, conditionMultipliers: { ...DEFAULT_CONDITION_MULTIPLIERS } }))}
              >
                Reset defaults
              </button>
              <button type="button" className="btn-primary text-xs" onClick={() => setConditionsModalOpen(false)}>
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Stateless Share Link & QR Code Modal */}
      {shareModalOpen && (
        <Modal isOpen title="Share Trade Link & QR Code" onClose={() => setShareModalOpen(false)} size="sm">
          <div className="space-y-3 text-center">
            <p className="text-xs text-text-secondary">
              This link encodes your trade directly in the URL — <strong>nothing is stored on the server</strong>. Have the other trader scan the QR code to review the exact same calculation.
            </p>
            {shareQrUrl && (
              <div className="mx-auto inline-block rounded-2xl border border-border bg-white p-3">
                <img src={shareQrUrl} alt="Trade share QR code" className="size-48" />
              </div>
            )}
            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                aria-label="Stateless share link"
                className="input flex-1 text-xs"
                value={shareUrl}
              />
              <button
                type="button"
                className="btn-primary shrink-0 text-xs"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(shareUrl)
                    toast.success('Copied stateless share link')
                  } catch {
                    toast.error('Could not copy link')
                  }
                }}
              >
                <Copy size={13} aria-hidden="true" /> Copy
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

function TradeItemPickerModal({
  side,
  activeTab,
  onChangeTab,
  currency,
  formatAmount,
  scannerEnabled,
  onAddItems,
  onClose,
}) {
  const sideLabel = side === 'mySide' ? 'My Side (Giving)' : 'Their Side (Receiving)'
  const [searchQ, setSearchQ] = useState('')
  const debouncedQ = useDebouncedValue(searchQ.trim(), 220)
  const [selectedVariantByCard, setSelectedVariantByCard] = useState({})
  const [addingId, setAddingId] = useState(null)

  // Paste list state
  const [pasteText, setPasteText] = useState('')
  const [pasteBusy, setPasteBusy] = useState(false)

  // Scanner state
  const [scanBusy, setScanBusy] = useState(false)
  const [scanMatches, setScanMatches] = useState([])
  const [scanMode, setScanMode] = useState(() => (
    typeof window !== 'undefined' && window.isSecureContext && Boolean(window.navigator?.mediaDevices?.getUserMedia)
      ? 'camera'
      : 'upload'
  ))
  const scanFileRef = useRef(null)

  // Custom / Slab item state
  const [customName, setCustomName] = useState('')
  const [customGrade, setCustomGrade] = useState('')
  const [customPrice, setCustomPrice] = useState('')
  const [customQty, setCustomQty] = useState(1)
  const [customCondition, setCustomCondition] = useState('NM')

  const { data: searchData, isFetching: searching } = useQuery({
    queryKey: ['trade-calc-search', debouncedQ],
    queryFn: () => searchProxyCards({ q: debouncedQ, page: 1, page_size: 24 }),
    enabled: activeTab === 'search' && debouncedQ.length >= 1,
    staleTime: 30_000,
  })

  const quoteAndAdd = async entries => {
    const quoted = await quoteShoppingCart(
      entries.map(e => ({ card_id: e.card_id, variant_key: e.variant_key || 'normal', quantity: e.quantity || 1, kind: 'raw' })),
      100,
    )
    const quoteByKey = new Map()
    for (const row of quoted?.items || []) {
      quoteByKey.set(`${row.card_id}:${row.variant_key || 'normal'}`, row)
    }
    const items = entries.map(e => {
      const qRow = quoteByKey.get(`${e.card_id}:${e.variant_key || 'normal'}`)
      return {
        kind: 'card',
        card_id: e.card_id,
        name: qRow?.card?.name || e.name || 'Card',
        set_name: qRow?.card?.set_ref?.name || e.set_name || '',
        number: qRow?.card?.number || e.number || '',
        variant_key: e.variant_key || 'normal',
        variant: qRow?.variant || e.variant || 'Normal',
        lang: qRow?.card?.lang || e.lang || 'en',
        image: qRow?.image_url || e.image || null,
        condition: 'NM',
        quantity: e.quantity || 1,
        base_price: qRow?.price_quote?.amount ?? e.base_price ?? null,
        manual_price: null,
        shop_availability: qRow?.shop_availability || e.shop_availability || [],
      }
    })
    onAddItems(items)
    return items.length
  }

  const handleAddSearchCard = async card => {
    const variants = card.variants?.length ? card.variants : [{ key: 'normal', name: 'Normal' }]
    const chosenKey = selectedVariantByCard[card.id] || variants[0].key
    const chosen = variants.find(v => v.key === chosenKey) || variants[0]
    setAddingId(card.id)
    try {
      await quoteAndAdd([{
        card_id: card.id,
        name: card.name,
        set_name: card.set_ref?.name || card.set_id || '',
        number: card.number || '',
        variant_key: chosen.key,
        variant: chosen.name,
        lang: card.lang || 'en',
        image: chosen.image_url || resolveChecklistImageUrl({ card }),
        quantity: 1,
      }])
      toast.success(`Added ${card.name} to ${sideLabel}`)
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Could not add card'))
    } finally {
      setAddingId(null)
    }
  }

  const handleRunScan = async file => {
    if (!file || scanBusy) return
    if (!isSupportedScannerImage(file)) {
      toast.error('Please select a JPG, PNG, or WebP card photo')
      return
    }
    setScanBusy(true)
    try {
      const result = await recognizeCardPublic(file, { language: 'auto' })
      const matches = result?.matches || []
      setScanMatches(matches)
      if (!matches.length) toast('No confident visual match found')
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Card scan failed'))
    } finally {
      setScanBusy(false)
    }
  }

  const handlePasteResolve = async () => {
    if (!pasteText.trim()) return
    setPasteBusy(true)
    try {
      const res = await resolveProxyDecklist(pasteText)
      const matched = res?.matched || []
      if (!matched.length) {
        toast.error('No matching cards found in that list')
        return
      }
      const count = await quoteAndAdd(matched.map(m => ({
        card_id: m.card_id,
        name: m.card?.name || 'Card',
        set_name: m.card?.set_ref?.name || '',
        number: m.card?.number || '',
        variant_key: m.variant_key || 'normal',
        variant: m.variant || 'Normal',
        lang: m.card?.lang || 'en',
        image: m.image_url || resolveChecklistImageUrl(m),
        quantity: m.copies || 1,
      })))
      toast.success(`Added ${count} card${count === 1 ? '' : 's'} to ${sideLabel}`)
      if (res?.unmatched?.length) {
        toast(`${res.unmatched.length} line(s) could not be matched`)
      }
      setPasteText('')
      onClose()
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Could not resolve card list'))
    } finally {
      setPasteBusy(false)
    }
  }

  const handleAddCustom = event => {
    event.preventDefault()
    if (!customName.trim()) {
      toast.error('Enter an item name')
      return
    }
    const parsedPrice = customPrice === '' ? null : Math.max(0, Number(customPrice) || 0)
    onAddItems([{
      kind: 'custom',
      name: customName.trim(),
      grade: customGrade.trim(),
      condition: customCondition,
      quantity: Math.max(1, Number(customQty) || 1),
      base_price: parsedPrice,
      manual_price: parsedPrice,
    }])
    toast.success(`Added ${customName.trim()} to ${sideLabel}`)
    setCustomName('')
    setCustomGrade('')
    setCustomPrice('')
    setCustomQty(1)
  }

  return (
    <Modal isOpen title={`Add to ${sideLabel}`} onClose={onClose} size="lg">
      <div className="space-y-4">
        <div className="flex flex-wrap gap-1.5 border-b border-border pb-3">
          {[
            ['search', 'Card Search', Search],
            ...(scannerEnabled ? [['scan', 'Scan Card', Camera]] : []),
            ['paste', 'Paste List', ClipboardList],
            ['custom', 'Custom / Slab', Sparkles],
          ].map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => onChangeTab(key)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                activeTab === key
                  ? 'bg-brand-red text-white'
                  : 'border border-border bg-bg-elevated text-text-secondary hover:text-text-primary'
              }`}
            >
              <Icon size={13} aria-hidden="true" /> {label}
            </button>
          ))}
        </div>

        {activeTab === 'search' && (
          <div className="space-y-3">
            <div className="relative">
              <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
              <input
                type="search"
                autoFocus
                className="input w-full pl-9 text-xs"
                placeholder="Search by card name or collector number (e.g. Pikachu, 025)…"
                value={searchQ}
                onChange={event => setSearchQ(event.target.value)}
              />
            </div>
            {searching ? (
              <LoadingIndicator compact label="Searching catalogue" />
            ) : !debouncedQ ? (
              <p className="text-xs text-text-muted">Type a card name or number to look up live public market prices.</p>
            ) : !(searchData?.cards?.length) ? (
              <p className="text-xs text-text-muted">No cards matched “{debouncedQ}”.</p>
            ) : (
              <div className="grid max-h-[52vh] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                {searchData.cards.map(card => {
                  const variants = card.variants?.length ? card.variants : [{ key: 'normal', name: 'Normal' }]
                  const chosenKey = selectedVariantByCard[card.id] || variants[0].key
                  const chosen = variants.find(v => v.key === chosenKey) || variants[0]
                  return (
                    <div key={card.id} className="flex items-center gap-2.5 rounded-xl border border-border bg-bg-elevated/40 p-2">
                      <img
                        src={chosen.image_url || resolveChecklistImageUrl({ card }) || '/pokeball.svg'}
                        alt={card.name}
                        className="h-14 w-10 shrink-0 rounded border border-border object-contain"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="truncate text-xs font-bold text-text-primary">{card.name}</p>
                        <p className="truncate text-[10px] text-text-muted">
                          {card.set_ref?.name || card.set_id} · #{card.number}
                        </p>
                        <div className="flex items-center gap-1.5">
                          {variants.length > 1 ? (
                            <select
                              className="select h-7 min-w-0 flex-1 py-0 text-[11px]"
                              value={chosenKey}
                              onChange={event => setSelectedVariantByCard(prev => ({ ...prev, [card.id]: event.target.value }))}
                            >
                              {variants.map(v => <option key={v.key} value={v.key}>{v.name}</option>)}
                            </select>
                          ) : (
                            <span className="flex-1 text-[10px] text-text-muted">{variants[0].name}</span>
                          )}
                          <button
                            type="button"
                            className="btn-primary shrink-0 px-2.5 py-1 text-[11px]"
                            disabled={addingId === card.id}
                            onClick={() => handleAddSearchCard(card)}
                          >
                            <Plus size={12} aria-hidden="true" /> Add
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === 'scan' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${scanMode === 'camera' ? 'bg-brand-red text-white' : 'btn-secondary'}`}
                onClick={() => setScanMode('camera')}
              >
                <Camera size={13} className="inline mr-1" /> Live camera
              </button>
              <button
                type="button"
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${scanMode === 'upload' ? 'bg-brand-red text-white' : 'btn-secondary'}`}
                onClick={() => setScanMode('upload')}
              >
                <Upload size={13} className="inline mr-1" /> Upload photo
              </button>
            </div>
            {scanMode === 'camera' ? (
              <div style={{ '--camera-chrome-height': '16rem' }}>
                <WebcamCapture onCapture={handleRunScan} onExit={() => setScanMode('upload')} paused={scanBusy} cropToGuide />
              </div>
            ) : (
              <div className="rounded-xl border-2 border-dashed border-border bg-bg-elevated/30 p-6 text-center space-y-2">
                <input
                  ref={scanFileRef}
                  type="file"
                  accept={SCANNER_IMAGE_ACCEPT}
                  className="hidden"
                  onChange={event => {
                    const f = event.target.files?.[0]
                    event.target.value = ''
                    if (f) handleRunScan(f)
                  }}
                />
                <p className="text-xs text-text-secondary">Upload a card photo to match locally using Image Hash.</p>
                <button type="button" className="btn-primary text-xs" disabled={scanBusy} onClick={() => scanFileRef.current?.click()}>
                  <Upload size={13} aria-hidden="true" /> {scanBusy ? 'Scanning…' : 'Choose card photo'}
                </button>
              </div>
            )}
            {scanBusy && <LoadingIndicator compact label="Matching card visually…" />}
            {scanMatches.length > 0 && (
              <div className="space-y-2 border-t border-border pt-3">
                <p className="text-xs font-bold text-text-primary">Matches ({scanMatches.length})</p>
                <div className="grid max-h-52 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                  {scanMatches.map(match => (
                    <div key={match.id} className="flex items-center gap-2 rounded-xl border border-border bg-bg-elevated/40 p-2">
                      <img src={match.image || match.images_small || '/pokeball.svg'} alt={match.name} className="h-12 w-9 rounded object-contain" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-bold text-text-primary">{match.name}</p>
                        <p className="truncate text-[10px] text-text-muted">
                          {match.set || match.set_id} {match.match_score != null ? `· ${match.match_score}%` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn-primary px-2.5 py-1 text-[11px]"
                        onClick={async () => {
                          await quoteAndAdd([{
                            card_id: match.catalogue_card_id || match.id,
                            name: match.name,
                            set_name: match.set || match.set_ref?.name || '',
                            number: match.number || '',
                            variant_key: match.variant_key || 'normal',
                            variant: match.variant || 'Normal',
                            image: match.image || match.images_small || null,
                            base_price: match.price_quote?.amount ?? null,
                            shop_availability: match.shop_availability || [],
                            quantity: 1,
                          }])
                          toast.success(`Added ${match.name} to ${sideLabel}`)
                        }}
                      >
                        <Plus size={12} /> Add
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'paste' && (
          <div className="space-y-3">
            <p className="text-xs text-text-secondary">
              Paste one card per line (PTCGL/Limitless format like <code>2 Pikachu OBF 025</code> or <code>1 Charizard ex</code>).
            </p>
            <textarea
              rows={6}
              className="input w-full font-mono text-xs"
              placeholder={'1 Pikachu OBF 025\n2 Eevee MEW 133 [Reverse Holo]'}
              value={pasteText}
              onChange={event => setPasteText(event.target.value)}
            />
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost text-xs" onClick={onClose}>Cancel</button>
              <button type="button" className="btn-primary text-xs" disabled={pasteBusy || !pasteText.trim()} onClick={handlePasteResolve}>
                {pasteBusy ? 'Resolving & pricing…' : `Resolve & add to ${sideLabel}`}
              </button>
            </div>
          </div>
        )}

        {activeTab === 'custom' && (
          <form onSubmit={handleAddCustom} className="space-y-3">
            <p className="text-xs text-text-secondary">
              Add a graded slab, sealed product, Japanese promo, or custom card with your own agreed trade value.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="text-xs text-text-secondary sm:col-span-2">
                Item name
                <input
                  type="text"
                  required
                  className="input mt-1 w-full text-xs"
                  placeholder="e.g. Umbreon VMAX Alt Art or 151 Booster Bundle"
                  value={customName}
                  onChange={event => setCustomName(event.target.value)}
                />
              </label>
              <label className="text-xs text-text-secondary">
                Grade / label (optional)
                <input
                  type="text"
                  className="input mt-1 w-full text-xs"
                  placeholder="e.g. PSA 10, Sealed, JP"
                  value={customGrade}
                  onChange={event => setCustomGrade(event.target.value)}
                />
              </label>
              <label className="text-xs text-text-secondary">
                Price ({currency})
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  className="input mt-1 w-full text-xs tabular-nums"
                  placeholder="0.00"
                  value={customPrice}
                  onChange={event => setCustomPrice(event.target.value)}
                />
              </label>
              <label className="text-xs text-text-secondary">
                Condition
                <select className="select mt-1 w-full text-xs" value={customCondition} onChange={event => setCustomCondition(event.target.value)}>
                  {TRADE_CONDITIONS.map(c => <option key={c.code} value={c.code}>{c.code} — {c.label}</option>)}
                </select>
              </label>
              <label className="text-xs text-text-secondary">
                Quantity
                <input
                  type="number"
                  min="1"
                  max="999"
                  className="input mt-1 w-full text-xs tabular-nums"
                  value={customQty}
                  onChange={event => setCustomQty(Math.max(1, Number(event.target.value) || 1))}
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" className="btn-ghost text-xs" onClick={onClose}>Done</button>
              <button type="submit" className="btn-primary text-xs">
                <Plus size={13} aria-hidden="true" /> Add custom item ({customPrice ? formatAmount(Number(customPrice) * customQty) : '—'})
              </button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  )
}

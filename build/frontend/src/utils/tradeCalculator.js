/**
 * Pure client-side state, pricing math, condition multipliers, stateless URL/QR encoding,
 * text summary formatting, PNG receipt rendering, and .pokevault-trade.json export/import
 * for the Public Trade Value Calculator. Zero server persistence for guests.
 */

import { triggerFileDownload } from './binderLocalStore'

export const TRADE_CALC_FORMAT = 'pokevault-trade-calc'
export const TRADE_CALC_VERSION = 1
const LS_KEY = 'pokevault-trade-calculator-v1'

export const TRADE_CONDITIONS = [
  { code: 'MT', label: 'Mint', defaultMultiplier: 100 },
  { code: 'NM', label: 'Near Mint', defaultMultiplier: 100 },
  { code: 'EX', label: 'Excellent', defaultMultiplier: 85 },
  { code: 'GD', label: 'Good', defaultMultiplier: 70 },
  { code: 'LP', label: 'Light Played', defaultMultiplier: 60 },
  { code: 'PL', label: 'Played', defaultMultiplier: 45 },
  { code: 'PO', label: 'Poor', defaultMultiplier: 30 },
]

export const DEFAULT_CONDITION_MULTIPLIERS = Object.fromEntries(
  TRADE_CONDITIONS.map(item => [item.code, item.defaultMultiplier]),
)

export function createDefaultTradeState() {
  return {
    title: 'Trade Offer',
    vendorMode: false,
    vendorPercent: 80,
    conditionMultipliers: { ...DEFAULT_CONDITION_MULTIPLIERS },
    mySide: [],
    theirSide: [],
  }
}

export function normalizeConditionMultipliers(raw) {
  const result = { ...DEFAULT_CONDITION_MULTIPLIERS }
  if (raw && typeof raw === 'object') {
    for (const { code } of TRADE_CONDITIONS) {
      const value = Number(raw[code])
      if (Number.isFinite(value) && value >= 0 && value <= 200) {
        result[code] = Math.round(value)
      }
    }
  }
  return result
}

export function normalizeTradeItem(raw, fallbackIdx = 0) {
  if (!raw || typeof raw !== 'object') return null
  const kind = ['card', 'custom', 'cash'].includes(raw.kind) ? raw.kind : 'card'
  const id = String(raw.id || `ti_${Date.now().toString(36)}_${fallbackIdx}_${Math.random().toString(36).slice(2, 6)}`)
  if (kind === 'cash') {
    const amount = Number(raw.cash_amount ?? raw.manual_price ?? 0)
    return {
      id,
      kind: 'cash',
      name: String(raw.name || 'Cash').trim() || 'Cash',
      cash_amount: Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) / 100 : 0,
      quantity: 1,
    }
  }
  const condition = TRADE_CONDITIONS.some(c => c.code === raw.condition) ? raw.condition : 'NM'
  const qty = Math.max(1, Math.min(999, Math.round(Number(raw.quantity) || 1)))
  const basePrice = raw.base_price != null && Number.isFinite(Number(raw.base_price)) ? Math.max(0, Number(raw.base_price)) : null
  const manualPrice = raw.manual_price !== '' && raw.manual_price != null && Number.isFinite(Number(raw.manual_price))
    ? Math.max(0, Number(raw.manual_price))
    : null

  return {
    id,
    kind,
    card_id: raw.card_id ? String(raw.card_id) : null,
    name: String(raw.name || 'Unnamed item').trim().slice(0, 120) || 'Unnamed item',
    set_name: raw.set_name ? String(raw.set_name).slice(0, 80) : '',
    number: raw.number ? String(raw.number).slice(0, 24) : '',
    variant_key: raw.variant_key ? String(raw.variant_key) : 'normal',
    variant: raw.variant ? String(raw.variant) : 'Normal',
    grade: raw.grade ? String(raw.grade).trim().slice(0, 32) : '',
    lang: raw.lang ? String(raw.lang) : 'en',
    image: raw.image ? String(raw.image) : null,
    condition,
    quantity: qty,
    base_price: basePrice,
    manual_price: manualPrice,
    shop_availability: Array.isArray(raw.shop_availability) ? raw.shop_availability : [],
  }
}

export function normalizeTradeState(raw) {
  const fallback = createDefaultTradeState()
  if (!raw || typeof raw !== 'object') return fallback
  const vendorPercent = Number(raw.vendorPercent)
  return {
    title: String(raw.title || 'Trade Offer').trim().slice(0, 100) || 'Trade Offer',
    vendorMode: Boolean(raw.vendorMode),
    vendorPercent: Number.isFinite(vendorPercent) && vendorPercent >= 1 && vendorPercent <= 150 ? Math.round(vendorPercent) : 80,
    conditionMultipliers: normalizeConditionMultipliers(raw.conditionMultipliers),
    mySide: Array.isArray(raw.mySide) ? raw.mySide.map(normalizeTradeItem).filter(Boolean) : [],
    theirSide: Array.isArray(raw.theirSide) ? raw.theirSide.map(normalizeTradeItem).filter(Boolean) : [],
  }
}

export function loadTradeCalculatorState() {
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (!raw) return createDefaultTradeState()
    return normalizeTradeState(JSON.parse(raw))
  } catch {
    return createDefaultTradeState()
  }
}

export function saveTradeCalculatorState(state) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(normalizeTradeState(state)))
    return true
  } catch {
    return false
  }
}

export function computeTradeItemUnitValue(item, conditionMultipliers = DEFAULT_CONDITION_MULTIPLIERS) {
  if (!item) return { value: 0, missingPrice: false }
  if (item.kind === 'cash') {
    return { value: Math.max(0, Number(item.cash_amount) || 0), missingPrice: false }
  }
  if (item.manual_price != null && item.manual_price !== '' && Number.isFinite(Number(item.manual_price))) {
    return { value: Math.max(0, Number(item.manual_price)), missingPrice: false }
  }
  if (item.base_price == null || !Number.isFinite(Number(item.base_price))) {
    return { value: 0, missingPrice: true }
  }
  const pct = Number(conditionMultipliers?.[item.condition] ?? 100) / 100
  return { value: Math.round(Math.max(0, Number(item.base_price)) * pct * 100) / 100, missingPrice: false }
}

export function computeSideTotals(items, conditionMultipliers, { vendorPercent = null } = {}) {
  let cardsRawTotal = 0
  let cashTotal = 0
  let missingPriceCount = 0
  let cardCount = 0

  for (const item of items || []) {
    if (item.kind === 'cash') {
      cashTotal += Math.max(0, Number(item.cash_amount) || 0)
      continue
    }
    const qty = Math.max(1, Number(item.quantity) || 1)
    cardCount += qty
    const { value, missingPrice } = computeTradeItemUnitValue(item, conditionMultipliers)
    if (missingPrice) missingPriceCount += 1
    cardsRawTotal += value * qty
  }

  cardsRawTotal = Math.round(cardsRawTotal * 100) / 100
  cashTotal = Math.round(cashTotal * 100) / 100
  const effectiveCards = vendorPercent != null
    ? Math.round(cardsRawTotal * (vendorPercent / 100) * 100) / 100
    : cardsRawTotal
  const effectiveTotal = Math.round((effectiveCards + cashTotal) * 100) / 100

  return {
    cardsRawTotal,
    effectiveCards,
    cashTotal,
    effectiveTotal,
    cardCount,
    missingPriceCount,
  }
}

export function computeTradeTotals(state) {
  const normalized = normalizeTradeState(state)
  const my = computeSideTotals(normalized.mySide, normalized.conditionMultipliers, {
    vendorPercent: normalized.vendorMode ? normalized.vendorPercent : null,
  })
  const their = computeSideTotals(normalized.theirSide, normalized.conditionMultipliers)

  const delta = Math.round((their.effectiveTotal - my.effectiveTotal) * 100) / 100
  const hasItems = normalized.mySide.length > 0 || normalized.theirSide.length > 0
  const missingPriceCount = my.missingPriceCount + their.missingPriceCount
  const baseDenom = Math.max(my.effectiveTotal, their.effectiveTotal, 0)
  const deltaPct = my.effectiveTotal > 0
    ? Math.round((delta / my.effectiveTotal) * 1000) / 10
    : (their.effectiveTotal > 0 ? 100 : 0)

  let fairness = 'empty'
  if (hasItems) {
    if (missingPriceCount > 0) fairness = 'missing'
    else if (baseDenom === 0 || Math.abs(delta) < 0.01) fairness = 'fair'
    else if (deltaPct >= 15) fairness = 'gain'
    else if (deltaPct >= -5) fairness = 'fair'
    else if (deltaPct >= -15) fairness = 'close'
    else fairness = 'lose'
  }

  const absDelta = Math.round(Math.abs(delta) * 100) / 100
  const cashToBalance = absDelta < 0.01
    ? { side: 'balanced', amount: 0 }
    : delta > 0
      ? { side: 'my', amount: absDelta }
      : { side: 'their', amount: absDelta }

  return {
    my,
    their,
    delta,
    deltaPct,
    fairness,
    cashToBalance,
    hasItems,
    missingPriceCount,
  }
}

export function serializeTradeFile(state) {
  const normalized = normalizeTradeState(state)
  return JSON.stringify({
    format: TRADE_CALC_FORMAT,
    version: TRADE_CALC_VERSION,
    exported_at: new Date().toISOString(),
    ...normalized,
  }, null, 2)
}

export function parseTradeFile(rawText) {
  let parsed
  try {
    parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText
  } catch {
    throw new Error('Could not parse trade file — expected a valid .pokevault-trade.json file.')
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid trade file.')
  }
  if (parsed.format && parsed.format !== TRADE_CALC_FORMAT) {
    throw new Error(`Unsupported file format "${parsed.format}". Expected a PokeVault trade calculator file.`)
  }
  return normalizeTradeState(parsed)
}

function bytesToBase64Url(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlToBytes(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function compactItem(item) {
  if (item.kind === 'cash') return ['$', item.cash_amount, item.name !== 'Cash' ? item.name : undefined]
  return [
    item.kind === 'custom' ? 'x' : 'c',
    item.name,
    item.quantity,
    item.condition,
    item.manual_price != null ? item.manual_price : null,
    item.base_price != null ? item.base_price : null,
    item.card_id || '',
    item.variant || 'Normal',
    item.set_name || '',
    item.number || '',
    item.grade || '',
  ]
}

function expandItem(row, idx) {
  if (!Array.isArray(row) || row.length < 2) return null
  if (row[0] === '$') {
    return normalizeTradeItem({ kind: 'cash', cash_amount: row[1], name: row[2] || 'Cash' }, idx)
  }
  return normalizeTradeItem({
    kind: row[0] === 'x' ? 'custom' : 'card',
    name: row[1],
    quantity: row[2],
    condition: row[3],
    manual_price: row[4],
    base_price: row[5],
    card_id: row[6] || null,
    variant: row[7] || 'Normal',
    set_name: row[8] || '',
    number: row[9] || '',
    grade: row[10] || '',
  }, idx)
}

/**
 * Stateless URL-safe encoding (zero backend DB storage).
 */
export function encodeStatelessTradeShare(state) {
  const normalized = normalizeTradeState(state)
  const payload = {
    v: 1,
    t: normalized.title,
    ...(normalized.vendorMode ? { vm: 1, vp: normalized.vendorPercent } : {}),
    m: normalized.mySide.map(compactItem),
    h: normalized.theirSide.map(compactItem),
  }
  const nonDefaultCm = {}
  for (const { code, defaultMultiplier } of TRADE_CONDITIONS) {
    if (normalized.conditionMultipliers[code] !== defaultMultiplier) {
      nonDefaultCm[code] = normalized.conditionMultipliers[code]
    }
  }
  if (Object.keys(nonDefaultCm).length) payload.cm = nonDefaultCm
  const json = JSON.stringify(payload)
  const bytes = new TextEncoder().encode(json)
  return bytesToBase64Url(bytes)
}

export function decodeStatelessTradeShare(encoded) {
  if (!encoded || typeof encoded !== 'string') return null
  try {
    const bytes = base64UrlToBytes(encoded.trim())
    const json = new TextDecoder().decode(bytes)
    const parsed = JSON.parse(json)
    if (!parsed || typeof parsed !== 'object') return null
    return normalizeTradeState({
      title: parsed.t || 'Shared Trade',
      vendorMode: Boolean(parsed.vm),
      vendorPercent: parsed.vp ?? 80,
      conditionMultipliers: parsed.cm || {},
      mySide: Array.isArray(parsed.m) ? parsed.m.map(expandItem).filter(Boolean) : [],
      theirSide: Array.isArray(parsed.h) ? parsed.h.map(expandItem).filter(Boolean) : [],
    })
  } catch {
    return null
  }
}

export function formatTradeTextSummary(state, totals, formatAmount) {
  const normalized = normalizeTradeState(state)
  const formatLine = item => {
    if (item.kind === 'cash') {
      return `• ${item.name}: ${formatAmount(item.cash_amount)}`
    }
    const { value, missingPrice } = computeTradeItemUnitValue(item, normalized.conditionMultipliers)
    const lineTotal = value * item.quantity
    const details = [item.set_name, item.number ? `#${item.number}` : '', item.variant !== 'Normal' ? item.variant : '', item.grade, item.condition]
      .filter(Boolean)
      .join(' · ')
    const priceStr = missingPrice ? 'Unpriced' : formatAmount(lineTotal)
    return `• ${item.quantity}x ${item.name}${details ? ` (${details})` : ''} — ${priceStr}`
  }

  const lines = [`**${normalized.title || 'Trade Summary'}**`, '']
  lines.push(`**My Side (Giving)** — ${formatAmount(totals.my.effectiveTotal)}${normalized.vendorMode ? ` (Cards @ ${normalized.vendorPercent}%)` : ''}`)
  if (normalized.mySide.length) lines.push(...normalized.mySide.map(formatLine))
  else lines.push('• (empty)')
  lines.push('')
  lines.push(`**Their Side (Receiving)** — ${formatAmount(totals.their.effectiveTotal)}`)
  if (normalized.theirSide.length) lines.push(...normalized.theirSide.map(formatLine))
  else lines.push('• (empty)')
  lines.push('')
  const deltaSign = totals.delta >= 0 ? '+' : ''
  lines.push(`**Net Difference:** ${deltaSign}${formatAmount(totals.delta)} (${deltaSign}${totals.deltaPct}%)`)
  if (totals.cashToBalance.side === 'my') {
    lines.push(`**To balance:** Add ${formatAmount(totals.cashToBalance.amount)} cash on My Side`)
  } else if (totals.cashToBalance.side === 'their') {
    lines.push(`**To balance:** Add ${formatAmount(totals.cashToBalance.amount)} cash on Their Side`)
  } else if (totals.hasItems && totals.missingPriceCount === 0) {
    lines.push('**Status:** Even trade')
  }
  return lines.join('\n')
}

export async function downloadTradeReceiptPng({ state, totals, formatAmount }) {
  const normalized = normalizeTradeState(state)
  const width = 920
  const maxRows = Math.max(normalized.mySide.length, normalized.theirSide.length, 1)
  const rowH = 38
  const height = Math.max(400, 210 + maxRows * rowH + 84)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')

  ctx.fillStyle = '#090d16'
  ctx.fillRect(0, 0, width, height)

  // Header
  ctx.fillStyle = '#111827'
  ctx.fillRect(24, 24, width - 48, 88)
  ctx.strokeStyle = 'rgba(255,255,255,0.12)'
  ctx.strokeRect(24.5, 24.5, width - 49, 87)

  ctx.fillStyle = '#f8fafc'
  ctx.font = 'bold 24px system-ui, -apple-system, sans-serif'
  ctx.fillText(normalized.title || 'PokeVault Trade Summary', 44, 62)

  ctx.fillStyle = '#94a3b8'
  ctx.font = '13px system-ui, -apple-system, sans-serif'
  const subtitle = normalized.vendorMode
    ? `Vendor Trade-In Mode (My Side cards @ ${normalized.vendorPercent}%) · Generated locally in PokeVault`
    : 'Generated locally in PokeVault Trade Value Calculator'
  ctx.fillText(subtitle, 44, 90)

  const colW = (width - 68) / 2
  const drawSide = (x, title, items, totalText, accentColor) => {
    ctx.fillStyle = '#0f172a'
    ctx.fillRect(x, 128, colW, height - 224)
    ctx.strokeStyle = 'rgba(255,255,255,0.1)'
    ctx.strokeRect(x + 0.5, 128.5, colW - 1, height - 225)

    ctx.fillStyle = accentColor
    ctx.fillRect(x, 128, colW, 4)

    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 16px system-ui, sans-serif'
    ctx.fillText(title, x + 16, 158)

    ctx.textAlign = 'right'
    ctx.fillStyle = '#f5c842'
    ctx.font = 'bold 16px system-ui, sans-serif'
    ctx.fillText(totalText, x + colW - 16, 158)
    ctx.textAlign = 'left'

    let y = 192
    if (!items.length) {
      ctx.fillStyle = '#64748b'
      ctx.font = '13px system-ui, sans-serif'
      ctx.fillText('No items added', x + 16, y)
      return
    }
    for (const item of items) {
      const { value, missingPrice } = computeTradeItemUnitValue(item, normalized.conditionMultipliers)
      const lineTotal = item.kind === 'cash' ? item.cash_amount : value * item.quantity
      const label = item.kind === 'cash'
        ? item.name
        : `${item.quantity}x ${item.name}${item.grade ? ` (${item.grade})` : ''}`
      ctx.fillStyle = '#e2e8f0'
      ctx.font = '600 13px system-ui, sans-serif'
      ctx.fillText(label.slice(0, 34), x + 16, y)

      const meta = item.kind === 'cash' ? 'Cash' : [item.condition, item.variant !== 'Normal' ? item.variant : ''].filter(Boolean).join(' · ')
      ctx.fillStyle = '#94a3b8'
      ctx.font = '11px system-ui, sans-serif'
      ctx.fillText(meta, x + 16, y + 15)

      ctx.textAlign = 'right'
      ctx.fillStyle = missingPrice ? '#fbbf24' : '#4ade80'
      ctx.font = 'bold 13px system-ui, sans-serif'
      ctx.fillText(missingPrice ? 'Unpriced' : formatAmount(lineTotal), x + colW - 16, y + 4)
      ctx.textAlign = 'left'

      y += rowH
    }
  }

  drawSide(24, 'My Side (Giving)', normalized.mySide, formatAmount(totals.my.effectiveTotal), '#ef4444')
  drawSide(24 + colW + 20, 'Their Side (Receiving)', normalized.theirSide, formatAmount(totals.their.effectiveTotal), '#22c55e')

  // Footer delta bar
  const footerY = height - 80
  ctx.fillStyle = '#111827'
  ctx.fillRect(24, footerY, width - 48, 56)
  ctx.strokeStyle = 'rgba(255,255,255,0.12)'
  ctx.strokeRect(24.5, footerY + 0.5, width - 49, 55)

  const sign = totals.delta >= 0 ? '+' : ''
  ctx.fillStyle = totals.delta >= 0 ? '#4ade80' : '#f87171'
  ctx.font = 'bold 18px system-ui, sans-serif'
  ctx.fillText(`Net Delta: ${sign}${formatAmount(totals.delta)} (${sign}${totals.deltaPct}%)`, 44, footerY + 34)

  ctx.textAlign = 'right'
  ctx.fillStyle = '#cbd5e1'
  ctx.font = '13px system-ui, sans-serif'
  const balanceMsg = totals.cashToBalance.side === 'my'
    ? `Add ${formatAmount(totals.cashToBalance.amount)} cash on My Side to balance`
    : totals.cashToBalance.side === 'their'
      ? `Add ${formatAmount(totals.cashToBalance.amount)} cash on Their Side to balance`
      : 'Balanced trade'
  ctx.fillText(balanceMsg, width - 44, footerY + 34)
  ctx.textAlign = 'left'

  const slug = String(normalized.title || 'trade').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'trade'
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('Could not generate receipt PNG.')
  triggerFileDownload(blob, `${slug}-receipt.png`, 'image/png')
}

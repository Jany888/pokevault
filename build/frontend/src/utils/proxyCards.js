import { matchesChecklistStatus } from './checklistFilters'
import { hasCatalogueImage, resolveChecklistImageUrl } from './imageUrl'

export const MAX_PROXY_CARDS = 2000
export const PROXY_PLACEHOLDER_URL = '/proxy-placeholder.png'

export function proxyLayout(paper = 'a4', size = 'template', options = 'dashed') {
  const [pageWidth, pageHeight] = paper === 'letter' ? [215.9, 279.4] : [210, 297]
  const [width, height] = size === 'standard' ? [63, 88] : [65, 90]
  const columns = Math.floor(pageWidth / width)
  const rows = Math.floor(pageHeight / height)
  const isObj = options && typeof options === 'object'
  const cutGuides = (isObj ? options.cutGuides : options) === 'crop' ? 'crop' : 'dashed'
  const useSpacing = isObj ? Boolean(options.spacing) : cutGuides === 'crop'
  let gutter = 0
  if (useSpacing) {
    const fits2mm = columns * width + (columns - 1) * 2 <= pageWidth - 4
      && rows * height + (rows - 1) * 2 <= pageHeight - 4
    gutter = fits2mm ? 2 : 1.5
  }
  const totalWidth = columns * width + Math.max(0, columns - 1) * gutter
  const totalHeight = rows * height + Math.max(0, rows - 1) * gutter
  return {
    paper: paper === 'letter' ? 'letter' : 'a4', width, height, columns, rows,
    perPage: columns * rows,
    gutter,
    spacing: useSpacing,
    cutGuides,
    offsetX: (pageWidth - totalWidth) / 2,
    offsetY: (pageHeight - totalHeight) / 2,
  }
}

export function mirroredBackSlot(slot, columns) {
  const row = Math.floor(slot / columns)
  const col = slot % columns
  return { row, col: columns - 1 - col }
}

function proxyVariantIdentity(entry, index) {
  const cardId = entry?.card?.id || entry?.card_id || null
  const variant = String(entry?.variant_key ?? entry?.variant ?? '').trim().toLowerCase()
  if (cardId) return `${cardId}::${variant}`
  if (entry?.id != null) return `entry:${entry.id}`
  return `idx:${index}`
}

/** Always print exactly one proxy per unique matching card variant (never multiple copies). */
export function proxySelection(entries, visibleEntries, scope = 'missing') {
  const source = scope === 'view' ? visibleEntries : entries
  const seen = new Set()
  const groups = []
  source.forEach((entry, index) => {
    if (scope !== 'view' && (entry.is_hidden || !matchesChecklistStatus(entry, scope))) return
    const key = proxyVariantIdentity(entry, index)
    if (seen.has(key)) return
    seen.add(key)
    groups.push({ entry, copies: 1 })
  })
  return { groups, count: groups.length }
}

export function proxyLabels(entry) {
  const card = entry.card || {}
  let number = String(card.number ?? '').replace(/^#/, '').trim()
  const total = Number(card.set_ref?.printed_total)
  if (/^\d+$/.test(number)) {
    const digits = Math.max(3, String(total > 0 ? total : number).length)
    number = number.padStart(digits, '0')
    if (Number.isInteger(total) && total > 0) number += `/${String(total).padStart(digits, '0')}`
  }
  return {
    name: card.name || 'Unnamed card',
    set: card.set_ref?.name || card.set_id || '',
    number: number ? `#${number}` : 'Number unknown',
    variant: entry.variant || card.rarity || 'Variant unknown',
    language: String(card.lang || '').toUpperCase(),
    imageUrl: resolveChecklistImageUrl(entry, 'large'),
    ...entry.proxy_labels,
  }
}

export function pokedexProxyEntries(rows, language, generation) {
  if (!Number.isInteger(generation) || generation < 1 || generation > 9) return []
  return rows.filter(row => row.generation === generation && (!row.language || row.language === language)).map(row => {
    const preferred = row.preferred_card?.lang === language ? row.preferred_card : null
    const card = preferred || { name: row.name_en, number: null, lang: language }
    return {
      id: `pokedex:${language}:${row.entry_id}`, card,
      variant: preferred ? 'Preferred card' : 'No preferred card',
      required_quantity: 1, owned_quantity: row.owned ? 1 : 0,
      placeholder_image_url: row.artwork_url || row.sprite_url,
      proxy_labels: {
        name: row.name_en, number: row.display_number || `#${String(row.dex_id).padStart(3, '0')}`,
        set: preferred ? `${preferred.set_ref?.name || preferred.set_id || 'Unknown set'} · ${proxyLabels({ card }).number}` : `Generation ${generation} · ${row.region || ''}`,
      },
    }
  })
}

/** Return only one sheet's copies, without expanding a large checklist in memory. */
export function proxyPreviewPage(selection, page, perPage) {
  const start = page * perPage
  const end = start + perPage
  const result = []
  let offset = 0
  for (const group of selection.groups) {
    const next = offset + group.copies
    for (let index = Math.max(start, offset); index < Math.min(end, next); index++) result.push({ entry: group.entry, index })
    offset = next
    if (offset >= end) break
  }
  return result
}

export function proxyFilename(name) {
  const safe = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'cards'
  return `${safe}-proxies.pdf`
}

export function proxyEmptyLastPageSlots(count, perPage) {
  const safeCount = Number(count) || 0
  const safePerPage = Number(perPage) || 0
  if (safeCount <= 0 || safePerPage <= 0) return 0
  const remainder = safeCount % safePerPage
  return remainder === 0 ? 0 : safePerPage - remainder
}

export function entryHasProxyArtwork(entry) {
  if (!entry) return false
  if (entry.image_url) return true
  const card = entry.card
  if (!card) return Boolean(entry.placeholder_image_url)
  return Boolean(
    card.image_override_url
    || card.custom_image_url
    || card.image_url
    || hasCatalogueImage(card)
    || entry.placeholder_image_url
  )
}

export function countMissingProxyArtwork(selection) {
  let entries = 0
  let copies = 0
  for (const group of selection?.groups || []) {
    if (!entryHasProxyArtwork(group.entry)) {
      entries += 1
      copies += Math.max(1, Number(group.copies) || 1)
    }
  }
  return { entries, copies }
}

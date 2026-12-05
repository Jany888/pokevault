import { matchesChecklistStatus } from './checklistFilters'
import { resolveChecklistImageUrl } from './imageUrl'

export const MAX_PROXY_CARDS = 2000
export const PROXY_PLACEHOLDER_URL = '/proxy-placeholder.png'

export function proxyLayout(paper = 'a4', size = 'template') {
  const [pageWidth, pageHeight] = paper === 'letter' ? [215.9, 279.4] : [210, 297]
  const [width, height] = size === 'standard' ? [63, 88] : [65, 90]
  const columns = Math.floor(pageWidth / width)
  const rows = Math.floor(pageHeight / height)
  return {
    paper: paper === 'letter' ? 'letter' : 'a4', width, height, columns, rows,
    perPage: columns * rows,
    offsetX: (pageWidth - columns * width) / 2,
    offsetY: (pageHeight - rows * height) / 2,
  }
}

/** Keep variants separate and quantities compact, including partial ownership. */
export function proxySelection(entries, visibleEntries, scope = 'missing', quantities = 'copies') {
  const source = scope === 'view' ? visibleEntries : entries
  const groups = source.filter(entry => scope === 'view' || (!entry.is_hidden && matchesChecklistStatus(entry, scope))).map(entry => {
    const required = Math.max(1, Math.trunc(Number(entry.required_quantity) || 1))
    const owned = Math.max(0, Math.trunc(Number(entry.owned_quantity) || 0))
    const copies = quantities === 'one' ? 1 : scope === 'missing' ? Math.max(0, required - owned) : scope === 'owned' ? owned : Math.max(required, owned)
    return { entry, copies }
  }).filter(group => group.copies > 0)
  return { groups, count: groups.reduce((total, group) => total + group.copies, 0) }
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

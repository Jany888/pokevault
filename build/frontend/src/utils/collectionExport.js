import { checklistOwnership, matchesChecklistStatus, tradeCopies } from './checklistFilters'
import { sortChecklistEntries } from './checklistSorting'

export const COLLECTION_EXPORT_SCOPES = [
  ['current', 'Current view'], ['collection', 'Collection (non-hidden variants)'],
  ['missing', 'Missing'], ['owned', 'Owned'], ['for_trade', 'For Trade'],
  ['hidden', 'Hidden cards'], ['all', 'All variants (including hidden)'],
]

const COLUMNS = [
  ['collection', 'Collection'], ['card_id', 'Card ID'], ['name', 'Name'], ['set_id', 'Set ID'], ['set_name', 'Set'],
  ['number', 'Card number'], ['language', 'Language'], ['set_release_date', 'Set release date'],
  ['variant', 'Variant'], ['variant_key', 'Variant key'], ['is_custom_variant', 'Custom variant'],
  ['rarity', 'Rarity'], ['category', 'Category'], ['types', 'Types'], ['hp', 'HP'], ['artist', 'Artist'],
  ['ownership', 'Ownership'], ['is_hidden', 'Hidden'], ['required_quantity', 'Required copies'],
  ['owned_quantity', 'Owned copies'], ['missing_quantity', 'Missing copies'], ['trade_quantity', 'Trade copies'],
  ['currency', 'Currency'], ['unit_price', 'Unit price'], ['eur_unit_price', 'EUR unit price'],
  ['price_source', 'Price source'], ['price_fallback_language', 'Price fallback language'],
]

export function collectionExportEntries(entries, currentEntries, scope, sort) {
  if (!COLLECTION_EXPORT_SCOPES.some(([value]) => value === scope)) throw new Error('Choose an export scope')
  return scope === 'current' ? [...currentEntries] : sortChecklistEntries(entries.filter(entry => matchesChecklistStatus(entry, scope)), sort)
}

const scalar = value => typeof value === 'string' || typeof value === 'number' ? value : null

function cardRecord(entry, collection, currency) {
  const card = entry.card || {}, set = card.set_ref || {}, quote = entry.price_quote
  const owned = Math.max(0, Number(entry.owned_quantity) || 0)
  const required = Math.max(1, Number(entry.required_quantity) || 1)
  const code = quote?.currency || entry.currency || currency
  const price = quote ? quote.amount ?? null : entry.price ?? null
  // Keep a strict field list: catalogue payloads can contain image URLs,
  // uploaded photos and nested variant artwork, none of which belong here.
  return {
    collection: collection.name, card_id: scalar(card.id), name: scalar(card.name),
    set_id: scalar(set.id || card.set_id || collection.set_id), set_name: scalar(set.name || collection.name),
    number: scalar(card.localId ?? card.number), language: scalar(card.lang),
    set_release_date: scalar(set.release_date || card.set_release_date),
    variant: scalar(entry.variant), variant_key: scalar(entry.variant_key), is_custom_variant: Boolean(entry.is_custom_variant),
    rarity: scalar(card.rarity), category: scalar(card.supertype), types: Array.isArray(card.types) ? card.types.map(scalar).filter(value => value != null) : [],
    hp: scalar(card.hp), artist: scalar(card.artist), ownership: checklistOwnership(entry), is_hidden: Boolean(entry.is_hidden),
    required_quantity: required, owned_quantity: owned, missing_quantity: entry.is_hidden ? 0 : Math.max(0, required - owned), trade_quantity: tradeCopies(entry),
    currency: code, unit_price: price, eur_unit_price: code === 'EUR' ? price : quote?.eur_quote?.amount ?? null,
    price_source: scalar(quote?.price_provider || quote?.source), price_fallback_language: scalar(quote?.fallback_language),
  }
}

function csvCell(value) {
  let text = value == null ? '' : Array.isArray(value) ? value.join('; ') : String(value)
  // Protect spreadsheet users without altering values in the JSON export.
  if (/^[\s\uFEFF]*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text)) text = `'${text}`
  return `"${text.replaceAll('"', '""')}"`
}

export function buildCollectionExport({ collection, entries, currentEntries = entries, scope = 'current', sort = 'number_asc', format = 'csv', currency = 'EUR', exportedAt = new Date() }) {
  if (!['csv', 'json'].includes(format)) throw new Error('Choose CSV or JSON')
  const selected = collectionExportEntries(entries, currentEntries, scope, sort)
  const cards = selected.map(entry => cardRecord(entry, collection, currency))
  const timestamp = exportedAt.toISOString()
  const name = String(collection.name || 'collection').normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 100) || 'collection'
  const content = format === 'json' ? `${JSON.stringify({ version: 1, exported_at: timestamp, collection: { id: collection.set_id, name: collection.name }, scope, count: cards.length, cards }, null, 2)}\n`
    : `\uFEFF${[COLUMNS.map(([, title]) => csvCell(title)).join(','), ...cards.map(card => COLUMNS.map(([key]) => csvCell(card[key])).join(','))].join('\r\n')}\r\n`
  return { content, count: cards.length, filename: `pokevault-${name}-${scope}-${timestamp.slice(0, 10)}.${format}`, mimeType: format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8' }
}

export function downloadCollectionExport(file) {
  const url = URL.createObjectURL(new Blob([file.content], { type: file.mimeType }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = file.filename
  document.body.appendChild(anchor)
  try { anchor.click() } finally { anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000) }
}

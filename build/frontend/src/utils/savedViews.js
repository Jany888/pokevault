import { parseCartBuyPrice } from './shoppingCart'
import { rangeState } from './cardRanges'
import { CARD_SORT_OPTIONS } from './checklistSorting'

const VALID_SHOP_CONDITIONS = ['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO']

export const SAVED_VIEW_SORT_OPTIONS = [
  ...CARD_SORT_OPTIONS,
  ['shop_price_asc', 'Shop price: low to high'],
  ['shop_price_desc', 'Shop price: high to low'],
  ['best_deal', 'Best deal (Shop vs Market)'],
]

export function defaultSavedSource(overrides = {}) {
  return {
    label: '',
    enabled: true,
    exclude: false,
    scope: 'catalogue',
    language: 'all',
    status: 'all',
    q: '',
    variant: '',
    set_id: null,
    set_ids: [],
    list_id: null,
    list_ids: [],
    rarities: [],
    min_price: null,
    max_price: null,
    price_source: 'market',
    price_currency: 'EUR',
    min_number: null,
    max_number: null,
    shop_availability: 'all',
    shop_ids: [],
    shop_conditions: [],
    shop_below_market: false,
    ...overrides,
  }
}

export function effectiveSetIds(source) {
  const fromList = Array.isArray(source?.set_ids) ? source.set_ids.filter(Boolean) : []
  if (fromList.length) return [...new Set(fromList)]
  return source?.set_id ? [source.set_id] : []
}

export function effectiveListIds(source) {
  const fromList = Array.isArray(source?.list_ids) ? source.list_ids.map(Number).filter(id => Number.isInteger(id) && id >= 1) : []
  if (fromList.length) return [...new Set(fromList)]
  return Number.isInteger(Number(source?.list_id)) && Number(source.list_id) >= 1 ? [Number(source.list_id)] : []
}

export function hasEnabledIncludeFilter(node) {
  if (!node) return false
  if (node.operation === 'source') {
    return Boolean(node.source && node.source.enabled !== false && !node.source.exclude)
  }
  return Array.isArray(node.operands) && node.operands.some(hasEnabledIncludeFilter)
}

/** Normalize locale-friendly money inputs, multi-set/list picks, and exclude/deduplicate rules. */
export function normalizeSavedDefinition(definition) {
  let leaves = 0
  const visit = (node, depth) => {
    if (!node || depth > 5) throw new Error('Use at most five merge levels')
    if (node.operation === 'source') {
      if (!node.source || ++leaves > 20) throw new Error('Use at most 20 filter sources')
      const source = node.source
      const isEnabled = source.enabled !== false
      const isExclude = Boolean(source.exclude)
      if (depth === 1 && (isExclude || !isEnabled)) throw new Error('Keep at least one enabled include filter')
      const min = parseCartBuyPrice(source.min_price ?? ''), max = parseCartBuyPrice(source.max_price ?? '')
      if (min === undefined || max === undefined || min != null && max != null && Number(min) > Number(max)) {
        throw new Error('Enter valid price bounds with the minimum no greater than the maximum')
      }

      const rawSets = [...new Set([...(source.set_id ? [source.set_id] : []), ...(Array.isArray(source.set_ids) ? source.set_ids : [])].map(s => String(s || '').trim()).filter(Boolean))]
      const rawLists = [...new Set([...(source.list_id ? [source.list_id] : []), ...(Array.isArray(source.list_ids) ? source.list_ids : [])].map(Number).filter(id => Number.isInteger(id) && id >= 1))]
      if (rawSets.length > 50) throw new Error('Choose at most 50 sets per filter')
      if (rawLists.length > 50) throw new Error('Choose at most 50 lists per filter')

      if (source.scope === 'list' && rawLists.length === 0) throw new Error('Choose at least one source list')
      if (source.scope === 'pokedex') {
        if (source.language === 'all' || !source.language) throw new Error('Choose one language for a Pokedex view')
        if (rawSets.length > 0 || rawLists.length > 0) throw new Error('Use Pokedex ownership filters without a source set or list')
      }

      const number = rangeState(source.min_number, source.max_number, 'number')
      if (!number.valid || number.active && source.scope !== 'collection') {
        throw new Error('Use a valid card-number range in an official collection')
      }

      const rarities = [...new Set((Array.isArray(source.rarities) ? source.rarities : []).map(r => String(r || '').trim()).filter(Boolean))]
      const shopAvailability = ['all', 'any', 'selected'].includes(source.shop_availability) ? source.shop_availability : 'all'
      const shopIds = Array.isArray(source.shop_ids)
        ? [...new Set(source.shop_ids.map(Number).filter(id => Number.isInteger(id) && id >= 1))].sort((a, b) => a - b)
        : []
      if (shopAvailability === 'selected' && shopIds.length === 0) throw new Error('Choose at least one shop')
      const rawConds = new Set((Array.isArray(source.shop_conditions) ? source.shop_conditions : []).map(c => String(c || '').trim().toUpperCase()))
      const shopConditions = shopAvailability === 'all' ? [] : VALID_SHOP_CONDITIONS.filter(code => rawConds.has(code))
      const priceSource = shopAvailability !== 'all' && source.price_source === 'shop' ? 'shop' : 'market'
      const shopBelowMarket = shopAvailability !== 'all' && Boolean(source.shop_below_market)

      const keepSets = ['catalogue', 'collection'].includes(source.scope) ? rawSets : []
      const keepLists = source.scope === 'list' ? rawLists : []

      return {
        ...node,
        source: {
          ...source,
          label: String(source.label || '').trim().slice(0, 60),
          enabled: isEnabled,
          exclude: isExclude,
          set_id: keepSets.length === 1 ? keepSets[0] : null,
          set_ids: keepSets,
          list_id: keepLists.length === 1 ? keepLists[0] : null,
          list_ids: keepLists,
          rarities,
          min_price: min,
          max_price: max,
          price_source: priceSource,
          min_number: number.min,
          max_number: number.max,
          shop_availability: shopAvailability,
          shop_ids: shopAvailability === 'selected' ? shopIds : [],
          shop_conditions: shopConditions,
          shop_below_market: shopBelowMarket,
        },
      }
    }
    if (!['any', 'all'].includes(node.operation) || !Array.isArray(node.operands) || node.operands.length < 2) {
      throw new Error('Choose at least two views to merge')
    }
    const operands = node.operands.map(child => visit(child, depth + 1))
    if (!operands.some(hasEnabledIncludeFilter)) {
      throw new Error('Keep at least one enabled include filter')
    }
    return {
      ...node,
      deduplicate: node.deduplicate !== false,
      operands,
    }
  }
  return visit(definition, 1)
}

export function countFilterSources(definition) {
  if (!definition) return 0
  if (definition.operation === 'source') return 1
  return (definition.operands || []).reduce((sum, child) => sum + countFilterSources(child), 0)
}

export function hasMultipleIncludeFilters(definition) {
  if (!definition || definition.operation === 'source') return false
  let includes = 0
  const walk = node => {
    if (!node) return
    if (node.operation === 'source') {
      if (node.source?.enabled !== false && !node.source?.exclude) includes += 1
      return
    }
    ;(node.operands || []).forEach(walk)
  }
  walk(definition)
  return includes > 1
}

export function lowestShopOfferPrice(shopAvailability = []) {
  if (!Array.isArray(shopAvailability) || shopAvailability.length === 0) return null
  let best = null
  const distinctPrices = new Set()
  for (const offer of shopAvailability) {
    if (offer?.price == null || Number.isNaN(Number(offer.price))) continue
    const amount = Number(offer.price)
    const currency = offer.currency || 'EUR'
    distinctPrices.add(`${currency}:${amount.toFixed(2)}`)
    if (!best || amount < best.amount) {
      best = { amount, currency, count: shopAvailability.length, multiple: false }
    }
  }
  if (!best) return null
  best.multiple = distinctPrices.size > 1
  return best
}

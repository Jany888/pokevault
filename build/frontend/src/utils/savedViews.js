import { parseCartBuyPrice } from './shoppingCart'
import { rangeState } from './cardRanges'

/** Normalize locale-friendly money inputs without changing nested merge logic. */
export function normalizeSavedDefinition(definition) {
  let leaves = 0
  const visit = (node, depth) => {
    if (!node || depth > 5) throw new Error('Use at most five merge levels')
    if (node.operation === 'source') {
      if (!node.source || ++leaves > 20) throw new Error('Use at most 20 filter sources')
      const source = node.source
      const min = parseCartBuyPrice(source.min_price ?? ''), max = parseCartBuyPrice(source.max_price ?? '')
      if (min === undefined || max === undefined || min != null && max != null && Number(min) > Number(max)) throw new Error('Enter valid price bounds with the minimum no greater than the maximum')
      if (source.scope === 'list' && !source.list_id) throw new Error('Choose a source list')
      if (source.scope === 'pokedex' && (source.language === 'all' || !source.language)) throw new Error('Choose one language for a Pokedex view')
      const number = rangeState(source.min_number, source.max_number, 'number')
      if (!number.valid || number.active && source.scope !== 'collection') throw new Error('Use a valid card-number range in an official collection')
      return { ...node, source: { ...source, min_price: min, max_price: max, min_number: number.min, max_number: number.max } }
    }
    if (!['any', 'all'].includes(node.operation) || !Array.isArray(node.operands) || node.operands.length < 2) throw new Error('Choose at least two views to merge')
    return { ...node, operands: node.operands.map(child => visit(child, depth + 1)) }
  }
  return visit(definition, 1)
}

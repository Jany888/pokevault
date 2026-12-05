import { describe, expect, it } from 'vitest'
import { displayedCardPrice, matchesRange, rangeState } from './cardRanges'

describe('card ranges', () => {
  it('includes both price endpoints and zero, excluding unknown prices only with active bounds', () => {
    const range = rangeState('0', '50')
    expect([null, undefined, '', -1, 0, 1, 50, 50.01].filter(value => matchesRange(value, range))).toEqual([0, 1, 50])
    expect(matchesRange(null, rangeState('', ''))).toBe(true)
    expect(matchesRange(5, rangeState('5,00', ''))).toBe(true)
    for (const values of [['10', '2'], ['-1', ''], ['NaN', ''], ['', '1.12345']]) expect(rangeState(...values).valid).toBe(false)
  })
  it('matches padded, printed and alphanumeric numbers without mixing their prefixes', () => {
    const numeric = rangeState('1', '50', 'number')
    expect(['001', '014/094', '50', '051', 'TG01', null].filter(value => matchesRange(value, numeric, 'number'))).toEqual(['001', '014/094', '50'])
    expect(matchesRange('TG02/TG30', rangeState('TG01', 'TG10', 'number'), 'number')).toBe(true)
    expect(rangeState('50', '1', 'number').valid).toBe(false)
  })
  it('uses the selected-currency quote, preserving zero and authoritative unknown prices', () => {
    expect(displayedCardPrice({ price_quote: { amount: 2500, currency: 'JPY', eur_quote: { amount: 15 } } })).toBe(2500)
    expect(displayedCardPrice({ price_quote: { amount: 0 } })).toBe(0)
    expect(displayedCardPrice({ price_quote: null, price_trend: 20 })).toBe(null)
    expect(displayedCardPrice({ price_trend: 20 })).toBe(20)
  })
})

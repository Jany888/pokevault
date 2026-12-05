import { describe, expect, it } from 'vitest'
import { compareCardPrice } from './PokedexSpecies'

describe('Pokedex price order', () => {
  it('sorts the displayed converted amounts rather than stale EUR fields', () => {
    const cheaper = { id: 'a', price_trend: 900, price_quote: { amount: 10, currency: 'USD' } }
    const dearer = { id: 'b', price_trend: 1, price_quote: { amount: 20, currency: 'USD' } }
    expect(compareCardPrice(cheaper, dearer, 'price_trend')).toBeLessThan(0)
    expect(compareCardPrice(cheaper, dearer, 'price_trend', 'desc')).toBeGreaterThan(0)
  })

  it('keeps an unavailable conversion at the end in either direction', () => {
    const unavailable = { id: 'a', price_trend: 1, price_quote: { amount: null, currency: 'CZK' } }
    const priced = { id: 'b', price_quote: { amount: 500, currency: 'CZK' } }
    expect(compareCardPrice(unavailable, priced, 'price_trend')).toBeGreaterThan(0)
    expect(compareCardPrice(unavailable, priced, 'price_trend', 'desc')).toBeGreaterThan(0)
  })

  it('retains legacy ordering when the response has no converted quote', () => {
    expect(compareCardPrice({ price_trend: 4 }, { price_trend: 8 }, 'price_trend')).toBeLessThan(0)
  })
})

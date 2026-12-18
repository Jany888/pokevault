import { describe, expect, it } from 'vitest'
import {
  computeTradeItemUnitValue,
  computeTradeTotals,
  createDefaultTradeState,
  decodeStatelessTradeShare,
  encodeStatelessTradeShare,
  formatTradeTextSummary,
  parseTradeFile,
  serializeTradeFile,
} from './tradeCalculator'

describe('tradeCalculator utilities', () => {
  it('scales base market prices by condition multiplier while honoring manual overrides', () => {
    const nm = computeTradeItemUnitValue({ kind: 'card', base_price: 20, condition: 'NM', manual_price: null })
    const ex = computeTradeItemUnitValue({ kind: 'card', base_price: 20, condition: 'EX', manual_price: null })
    const override = computeTradeItemUnitValue({ kind: 'card', base_price: 20, condition: 'PO', manual_price: 15 })
    expect(nm).toEqual({ value: 20, missingPrice: false })
    expect(ex).toEqual({ value: 17, missingPrice: false })
    expect(override).toEqual({ value: 15, missingPrice: false })
  })

  it('applies vendor trade-in percentage only to My Side cards and keeps cash at 100%', () => {
    const state = {
      ...createDefaultTradeState(),
      vendorMode: true,
      vendorPercent: 80,
      mySide: [
        { id: '1', kind: 'card', name: 'Pikachu', quantity: 2, condition: 'NM', base_price: 50, manual_price: null },
        { id: '2', kind: 'cash', name: 'Cash', cash_amount: 10 },
      ],
      theirSide: [
        { id: '3', kind: 'card', name: 'Charizard', quantity: 1, condition: 'NM', base_price: 100, manual_price: null },
      ],
    }
    const totals = computeTradeTotals(state)
    expect(totals.my.cardsRawTotal).toBe(100)
    expect(totals.my.effectiveCards).toBe(80)
    expect(totals.my.cashTotal).toBe(10)
    expect(totals.my.effectiveTotal).toBe(90)
    expect(totals.their.effectiveTotal).toBe(100)
    expect(totals.delta).toBe(10)
    expect(totals.cashToBalance).toEqual({ side: 'my', amount: 10 })
  })

  it('round-trips .pokevault-trade.json and stateless URL/QR share payloads', () => {
    const original = {
      ...createDefaultTradeState(),
      title: 'Card Show Trade',
      vendorMode: true,
      vendorPercent: 75,
      mySide: [
        { id: 'a', kind: 'card', card_id: 'sv3-25_en', name: 'Pikachu', set_name: 'Obsidian Flames', number: '025', variant: 'Holo', condition: 'EX', quantity: 2, base_price: 10, manual_price: null },
      ],
      theirSide: [
        { id: 'b', kind: 'custom', name: 'PSA 10 Eevee', grade: 'PSA 10', condition: 'MT', quantity: 1, base_price: 30, manual_price: 30 },
        { id: 'c', kind: 'cash', name: 'Cash', cash_amount: 5 },
      ],
    }
    const json = serializeTradeFile(original)
    const fromJson = parseTradeFile(json)
    expect(fromJson.title).toBe('Card Show Trade')
    expect(fromJson.vendorPercent).toBe(75)
    expect(fromJson.mySide).toHaveLength(1)
    expect(fromJson.theirSide).toHaveLength(2)

    const encoded = encodeStatelessTradeShare(original)
    const decoded = decodeStatelessTradeShare(encoded)
    expect(decoded.title).toBe('Card Show Trade')
    expect(decoded.vendorMode).toBe(true)
    expect(decoded.vendorPercent).toBe(75)
    expect(decoded.mySide[0].name).toBe('Pikachu')
    expect(decoded.mySide[0].condition).toBe('EX')
    expect(decoded.theirSide[0].grade).toBe('PSA 10')
    expect(decoded.theirSide[1].cash_amount).toBe(5)

    const summary = formatTradeTextSummary(decoded, computeTradeTotals(decoded), v => `€${v.toFixed(2)}`)
    expect(summary).toContain('Card Show Trade')
    expect(summary).toContain('Pikachu')
    expect(summary).toContain('PSA 10 Eevee')
  })
})

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const config = vi.hoisted(() => ({ currency: 'JPY', settings: { cross_language_price_fallback: 'true' } }))
vi.mock('../contexts/SettingsContext', () => ({
  useSettings: () => ({ ...config, pricePrimary: 'trend', pricePrimaryField: 'price_trend',
    formatCataloguePrice: (amount, code) => new Intl.NumberFormat('en', { style: 'currency', currency: code || config.currency }).format(amount),
    formatPrice: amount => `JPY ${amount * 175} (€${amount})`,
  }),
}))

import CardPrice from './CardPrice'
import PriceValue from './PriceValue'

const euro = { currency: 'EUR', amount: 91.67, bank_buy: 83.33, bank_sell: 100 }
const yen = { currency: 'JPY', amount: 16083.33, bank_buy: 14166.67, bank_sell: 18000, eur_quote: euro }
const render = (component, props) => renderToStaticMarkup(createElement(component, props))

beforeEach(() => { config.currency = 'JPY'; config.settings.cross_language_price_fallback = 'true' })

describe('shared card prices', () => {
  it('shows the native selected price beside its independently converted EUR price', () => {
    const markup = render(CardPrice, { card: { price_quote: yen, price_trend: 999 } })
    expect(markup).toContain('¥16,083')
    expect(markup).toContain('€91.67')
    expect(markup).not.toContain('999')
  })

  it('shows EUR once when it is the selected currency', () => {
    config.currency = 'EUR'
    const markup = render(PriceValue, { quote: euro })
    expect(markup.match(/€91.67/g)).toHaveLength(1)
  })

  it('shows estimated values without grade badges while keeping source and fallback indicators', () => {
    const markup = render(PriceValue, { quote: { ...yen, grade_estimate: true, includes_grade_estimates: true,
      price_provider: 'PriceCharting', fallback_language: 'en', price_stale: true } })
    expect(markup).toContain('16,083')
    expect(markup).toContain('Price source: PriceCharting')
    expect(markup).toContain('EN fallback')
    expect(markup).toContain('Cached guide')
    expect(markup).not.toContain('Grade estimate')
    expect(markup).not.toContain('Includes grade estimates')
  })

  it('labels an English estimate and suppresses it immediately when fallback is off', () => {
    const quote = { ...yen, fallback_language: 'en' }
    expect(render(CardPrice, { card: { price_quote: quote } })).toContain('EN fallback')
    config.settings.cross_language_price_fallback = 'false'
    const markup = render(CardPrice, { card: { price_quote: quote } })
    expect(markup).not.toContain('EN fallback')
    expect(markup).not.toContain('16,083')
    expect(markup).not.toContain('91.67')
    expect(markup).toContain('—')
  })

  it('uses the exact variant and never resurrects raw prices after the server marks it unknown', () => {
    const card = { price_quote: yen, price_trend: 999, variant_price_quotes: { Holo: null, Normal: { ...yen, amount: 500 } } }
    const missing = render(CardPrice, { card, variant: 'Holo' })
    expect(missing).toContain('—')
    expect(missing).not.toContain('16,083')
    expect(missing).not.toContain('999')
    expect(render(CardPrice, { card, variant: 'Normal' })).toContain('¥500')
  })

  it('shows a dash for an unknown price and never fills it with a stale raw fallback', () => {
    const markup = render(CardPrice, { card: { price_quote: null, price_trend: 999, price_source_lang: 'en' } })
    expect(markup).toContain('—')
    expect(markup).not.toContain('999')
  })
})

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import CardPriceDetails, { cardmarketPriceBreakdown, tcgplayerPriceBreakdown } from './CardPriceDetails'

vi.mock('../../contexts/SettingsContext', () => ({
  useSettings: () => ({
    t: key => key,
    formatPrice: value => `DKK ${Number(value).toFixed(2)}`,
    formatUsdPrice: value => `DKK ${Number(value).toFixed(2)}`,
    formatCataloguePrice: (value, code = 'DKK') => `${code} ${Number(value).toFixed(2)}`,
    pricePrimary: 'trend',
    pricePrimaryField: 'price_trend',
    settings: {},
    currency: 'DKK',
  }),
}))

const card = {
  id: 42,
  name: 'Lugia V',
  number: '138',
  set_id: 'swsh12',
  price_trend: 16.23,
  price_market: 20.43,
  price_avg1: 16.67,
  price_avg7: 16.52,
  price_avg30: 19.41,
  price_low: 7.5,
  price_trend_holo: 18.1,
  price_market_holo: 19.2,
  price_tcg_normal_market: 9.5,
  price_tcg_reverse_market: 11.25,
  price_tcg_holo_market: 14,
  cardmarket_products: [{ product_id: 12345, variant: 'Holo' }],
}

function renderPriceDetails(props = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return renderToStaticMarkup(createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(CardPriceDetails, { card, variant: 'Holo', ...props }),
  ))
}

describe('CardPriceDetails', () => {
  it('starts regular PriceCharting card details at RAW without displaying retained legacy price fields', () => {
    const markup = renderPriceDetails({ card: { ...card, id: 'pc-card', pricing_provider: 'PriceCharting', price_quote: null } })
    expect(markup).toContain('PriceCharting prices')
    expect(markup).toContain('<option value="Ungraded" selected="">Ungraded</option>')
    expect(markup).not.toContain('TCGPlayer')
    expect(markup).not.toContain('prices.cardmarketTitle')
    expect(markup).not.toContain('DKK 16.23')
  })

  it('uses the selected variant source rather than the cards default source', () => {
    const markup = renderPriceDetails({ card: { ...card, id: 'mixed-source', pricing_provider: 'TCGCollector',
      variant_price_quotes: { Holo: { amount: null, price_provider: 'PriceCharting' } } } })
    expect(markup).toContain('PriceCharting prices')
    expect(markup).not.toContain('RAW (ungraded) · TCGCollector')
    expect(markup).not.toContain('prices.cardmarketTitle')
  })

  it('labels a selected manual override and omits unrelated fetched-price breakdowns', () => {
    const markup = renderPriceDetails({ card: { ...card, pricing_provider: 'TCGCollector',
      variant_price_quotes: { Holo: { amount: 8, currency: 'DKK', price_provider: 'Manual' } } } })
    expect(markup).toContain('Manual price')
    expect(markup).toContain('DKK 8.00')
    expect(markup).not.toContain('RAW (ungraded) · TCGCollector')
    expect(markup).not.toContain('prices.cardmarketTitle')
  })
  it('renders the shared Cardmarket, purchase, and TCGPlayer information', () => {
    const markup = renderPriceDetails()

    expect(markup).toContain('prices.cardmarketTitle')
    expect(markup).toContain('DKK 16.23')
    expect(markup).toContain('cardmarket.buy')
    expect(markup).toContain('TCGPlayer')
    expect(markup).toContain('DKK 9.50')
    expect(markup).toContain('DKK 11.25')
    expect(markup).toContain('DKK 14.00')
  })

  it('keeps collection-specific content as a thin addition to the shared details', () => {
    const markup = renderPriceDetails({
      summary: createElement('div', null, 'Purchase price and collection value'),
    })

    expect(markup).toContain('Purchase price and collection value')
    expect(markup).toContain('prices.cardmarketTitle')
    expect(markup).toContain('TCGPlayer')
  })

  it('omits the primary price when only secondary Cardmarket values exist', () => {
    const secondaryOnlyCard = {
      ...card,
      price_trend: null,
      price_market: null,
      price_trend_holo: null,
      price_market_holo: null,
      price_avg1: 12.34,
      price_avg7: null,
      price_avg30: null,
      price_low: null,
    }
    const markup = renderPriceDetails({ card: secondaryOnlyCard, variant: 'Normal' })

    expect(markup).toContain('DKK 12.34')
    expect(markup).not.toContain('DKK 0.00')
  })
})

describe('price breakdowns', () => {
  it('keeps Collector prices attached to the named printing and skips missing quotes', () => {
    const printings = [
      { variantId: 'tcgc:363', label: 'Normal Holo', pricing: { tcgplayer: { unit: 'USD', marketPrice: 76.03 } } },
      { variantId: 'tcgc:388', label: 'Normal Holo (Shadowless)', pricing: { tcgplayer: { unit: 'USD', marketPrice: 490.98 } } },
      { variantId: 'tcgc:1119', label: '1st Edition Holo' },
    ]
    expect(tcgplayerPriceBreakdown({ ...card, variants_detailed: printings })).toEqual([
      { key: 'tcgc:363', val: 76.03, label: 'Normal Holo' },
      { key: 'tcgc:388', val: 490.98, label: 'Normal Holo (Shadowless)' },
    ])
  })

  it('uses reverse-holo Cardmarket values for a reverse-holo owned copy', () => {
    expect(cardmarketPriceBreakdown(card, 'Reverse Holo')).toEqual([
      { key: 'trend', val: 18.1 },
      { key: 'avg', val: 19.2 },
    ])
  })

  it('falls back to the regular Cardmarket values when reverse prices are unavailable', () => {
    const withoutReversePrices = { ...card, price_trend_holo: null, price_market_holo: null }
    expect(cardmarketPriceBreakdown(withoutReversePrices, 'Reverse Holo')).toEqual([
      { key: 'trend', val: 16.23 },
      { key: 'avg', val: 20.43 },
      { key: 'avg1', val: 16.67 },
      { key: 'avg7', val: 16.52 },
      { key: 'avg30', val: 19.41 },
      { key: 'low', val: 7.5 },
    ])
  })

  it('normalizes the three supported TCGPlayer variants', () => {
    expect(tcgplayerPriceBreakdown(card)).toEqual([
      { key: 'tcg-normal', val: 9.5, label: 'Normal' },
      { key: 'tcg-reverse', val: 11.25, label: 'Reverse' },
      { key: 'tcg-holo', val: 14, label: 'Holo' },
    ])
  })
})

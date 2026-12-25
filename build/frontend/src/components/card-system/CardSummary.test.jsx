import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import CardSummary from './CardSummary'

const source = { list_id: 1, list_name: 'For trades', quantity: 2, variant_key: 'reverse holo', variant: 'Reverse Holo' }
const card = { id: 'card_en', name: 'Pokemon', availability: [source] }
const render = props => renderToStaticMarkup(createElement(CardSummary, { card, price: null, ...props }))

describe('exact variant availability', () => {
  it('offers an accessible hint for an available matching finish', () => {
    expect(render({ variants: [{ key: 'reverse holo', name: 'Reverse Holo' }] })).toContain('aria-label="Availability for Pokemon help"')
  })

  it('never implies another finish can supply the requested variant', () => {
    expect(render({ variants: [{ key: 'normal', name: 'Normal' }] })).not.toContain('Availability for')
    expect(render({ variants: ['Normal'] })).not.toContain('Availability for')
    expect(render({ variants: [{ key: 'custom-reverse', name: 'Reverse Holo' }] })).not.toContain('Availability for')
  })

  it('allows a list-owned target to suppress generic card availability', () => {
    expect(render({ availability: [] })).not.toContain('Availability for')
  })

  it('shows availability when browsing all finishes or a named finish', () => {
    expect(render({})).toContain('Availability for Pokemon help')
    expect(render({ variants: ['Reverse Holo'] })).toContain('Availability for Pokemon help')
    expect(render({ card: { name: 'Unknown' } })).not.toContain('Availability for')
  })

  it('shows a distinct shop availability indicator separately from personal copies', () => {
    const shopOffer = {
      offer_id: 10,
      shop_id: 1,
      shop_name: 'SpaceCardsKE',
      variant_key: 'reverse',
      variant_match: 'exact',
      quantity: 2,
      price: 12.5,
      currency: 'EUR',
      product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Demo/Pokemon',
    }
    const htmlBoth = render({
      variants: [{ key: 'reverse', name: 'Reverse Holo' }],
      availability: [{ ...source, variant_key: 'reverse' }],
      shopAvailability: [shopOffer],
    })
    expect(htmlBoth).toContain('aria-label="Availability for Pokemon help"')
    expect(htmlBoth).toContain('aria-label="Shop availability for Pokemon help"')

    const htmlShopOnly = render({
      variants: [{ key: 'reverse', name: 'Reverse Holo' }],
      availability: [],
      shopAvailability: [shopOffer],
    })
    expect(htmlShopOnly).not.toContain('aria-label="Availability for Pokemon help"')
    expect(htmlShopOnly).toContain('aria-label="Shop availability for Pokemon help"')

    const htmlCardLevelMatch = render({
      variants: [{ key: 'normal', name: 'Normal' }],
      availability: [],
      shopAvailability: [{ ...shopOffer, variant_key: null, variant_match: 'card' }],
    })
    expect(htmlCardLevelMatch).toContain('aria-label="Shop availability for Pokemon help"')

    const htmlNormalHoloKey = render({
      variants: [{ key: 'normal_holo', name: 'Normal Holo' }],
      availability: [],
      shopAvailability: [{ ...shopOffer, variant_key: 'normal_holo' }],
    })
    expect(htmlNormalHoloKey).toContain('aria-label="Shop availability for Pokemon help"')

    const htmlNormalHoloString = render({
      variants: ['Normal Holo'],
      availability: [],
      shopAvailability: [{ ...shopOffer, variant_key: 'normal_holo' }],
    })
    expect(htmlNormalHoloString).toContain('aria-label="Shop availability for Pokemon help"')
  })
})

describe('variant tag capping and overflow trigger', () => {
  it('shows up to 2 variant tags cleanly without an overflow trigger when 2 or fewer exist', () => {
    const html = render({
      variants: [
        { key: 'normal_holo', name: 'Normal Holo' },
        { key: 'reverse', name: 'Reverse Holo' },
      ],
    })
    expect(html).toContain('Normal Holo')
    expect(html).toContain('Reverse Holo')
    expect(html).not.toContain('data-variant-overflow="true"')
  })

  it('caps inline tags at 2 and renders an interactive ... overflow button for 3+ variants', () => {
    const html = render({
      variants: [
        { key: 'normal_holo', name: 'Normal Holo' },
        { key: 'reverse', name: 'Reverse Holo' },
        { key: 'cosmos', name: 'Cosmos Holo' },
        { key: 'non_holo', name: 'Non-holo' },
      ],
    })
    expect(html).toContain('Normal Holo')
    expect(html).toContain('Reverse Holo')
    expect(html).not.toContain('>Cosmos Holo<')
    expect(html).not.toContain('>Non-holo<')
    expect(html).toContain('data-variant-overflow="true"')
    expect(html).toContain('aria-label="Show all 4 variants for Pokemon"')
    expect(html).toContain('>...</button>')
  })

  it('omits the variant row completely when no variants are provided', () => {
    const html = render({ variants: [] })
    expect(html).not.toContain('card-variant-tags')
  })

  it('keeps long variant pairs on one line by collapsing the second long tag into ...', () => {
    const toppsPair = render({
      variants: [
        { key: 'blue', name: 'Non-holo (Blue Topps Logo)' },
        { key: 'black', name: 'Non-holo (Black Topps Logo)' },
      ],
    })
    expect(toppsPair).toContain('Non-holo (Blue Topps Logo)')
    expect(toppsPair).not.toContain('>Non-holo (Black Topps Logo)<')
    expect(toppsPair).toContain('data-variant-overflow="true"')
    expect(toppsPair).toContain('aria-label="Show all 2 variants for Pokemon"')

    const toppsTriple = render({
      variants: [
        { key: 'chrome', name: 'Chrome' },
        { key: 'spectra', name: 'Chrome (Spectra)' },
        { key: 'sparkle', name: 'Chrome (Sparkle)' },
      ],
    })
    expect(toppsTriple).toContain('>Chrome<')
    expect(toppsTriple).not.toContain('>Chrome (Spectra)<')
    expect(toppsTriple).toContain('data-variant-overflow="true"')
    expect(toppsTriple).toContain('aria-label="Show all 3 variants for Pokemon"')
  })
})

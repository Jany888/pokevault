import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TradeHealthBar } from './Trades'
import english from '../i18n/locales/en.json'

const render = (outgoingValue, incomingValue, missingPrices = false) => renderToStaticMarkup(createElement(TradeHealthBar, {
  outgoingValue, incomingValue, missingPrices,
  t: key => key.split('.').reduce((value, part) => value[part], english),
  formatPrice: value => `$${value.toFixed(2)}`,
}))

describe('trade profit/loss display', () => {
  it('does not invent a score or profit for an empty draft', () => {
    const markup = render(0, 0)
    expect(markup).toContain('No trade yet')
    expect(markup).toContain('Add cards or money to compare values.')
    expect(markup).not.toContain('/100')
    expect(markup).not.toContain('+$0.00')
  })
  it.each([[100, 125, '+25%', '+$25.00'], [100, 50, '-50%', '$-50.00'], [100, 100, '0%', '+$0.00']])('uses the actual give value for %i → %i', (outgoing, incoming, percent, delta) => {
    const markup = render(outgoing, incoming)
    expect(markup).toContain(percent)
    expect(markup).toContain(delta)
    expect(markup).not.toContain('/100')
  })
  it('does not invent a percentage when there is no give value', () => {
    const markup = render(0, 50)
    expect(markup).toContain('+$50.00')
    expect(markup).toContain('A percentage needs a value on the give side.')
    expect(markup).not.toContain('100%')
  })
  it('leaves profit unknown when any selected card is missing a value', () => {
    const markup = render(100, 50, true)
    expect(markup).toContain('Missing prices')
    expect(markup).not.toContain('-50%')
    expect(markup).not.toContain('$-50.00')
  })
})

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
})

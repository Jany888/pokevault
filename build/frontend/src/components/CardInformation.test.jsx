import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import CardInformation from './CardInformation'

describe('saved card information', () => {
  it('shows set release, zero retreat, multilingual rules, and every available rule field', () => {
    const html = renderToStaticMarkup(createElement(CardInformation, { card: {
      name: 'Bulbasaur', number: '143', lang: 'ja', retreat: 0, hp: '70', artist: 'Test artist',
      set_ref: { name: 'Stellar Crown', release_date: '2024-09-13', series: 'Scarlet & Violet', printed_total: 142, total: 175 },
      abilities: [{ name: 'Ability', effect: 'Full ability description' }],
      attacks: [{ name: 'つるのムチ', cost: ['Grass'], damage: '20+', effect: 'Full attack description' }],
      weaknesses: [{ type: 'Fire', value: '×2' }], card_effect: '<script>never execute</script>',
      last_price_sync_success_at: '2026-11-20T08:00:00',
    } }))
    for (const text of ['Stellar Crown', '2024-09-13', 'Test artist', 'Full ability description', 'つるのムチ', '20+', 'Full attack description', 'Fire', '×2']) expect(html).toContain(text)
    expect(html).toContain('Retreat cost</dt><dd class="mt-1 whitespace-pre-wrap break-words text-text-primary">0</dd>')
    expect(html).toContain('2026-11-20T08:00:00.000Z')
    expect(html).not.toContain('<script>')
  })

  it('keeps incomplete catalogue records usable', () => {
    const html = renderToStaticMarkup(createElement(CardInformation, { card: { name: 'Unknown', abilities: [null], last_price_sync_success_at: 'invalid' } }))
    expect(html).toContain('Release date unknown')
    expect(html).not.toContain('Invalid Date')
  })
})

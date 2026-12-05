import { describe, expect, it } from 'vitest'
import { isPokedexComplete } from './pokedexCompletion'

describe('explicit preferred-card completion', () => {
  it('ignores owned inventory and a stale aggregate flag without a preferred card', () => {
    expect(isPokedexComplete({ owned: true, owned_cards: 5 })).toBe(false)
    expect(isPokedexComplete({ preferred_card_id: 'deleted', preferred_card: null, ownership_override: true })).toBe(false)
  })

  it('requires an explicit ownership mark as well as an available preferred card', () => {
    const preferred = { id: 'preferred_en' }
    for (const ownership_override of [undefined, null, false, 'true']) {
      expect(isPokedexComplete({ preferred_card: preferred, owned: true, ownership_override })).toBe(false)
    }
    expect(isPokedexComplete({ preferred_card: preferred, ownership_override: true })).toBe(true)
  })
})

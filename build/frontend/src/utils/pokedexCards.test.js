import { describe, expect, it, vi } from 'vitest'
import { loadAllPokedexCards } from './pokedexCards'

describe('complete Pokémon printing lists', () => {
  it('loads remaining pages instead of stopping at 2000 cards', async () => {
    const first = Array.from({ length: 2000 }, (_, index) => ({ id: `card-${index}` }))
    const fetchPage = vi.fn()
      .mockResolvedValueOnce({ data: { data: first, total_count: 2001 } })
      .mockResolvedValueOnce({ data: { data: [{ id: 'last-card' }], total_count: 2001 } })
    const result = await loadAllPokedexCards(fetchPage, { dex_id: 25, lang: 'all' })
    expect(result.data).toHaveLength(2001)
    expect(result.data.at(-1).id).toBe('last-card')
    expect(fetchPage).toHaveBeenLastCalledWith({ dex_id: 25, lang: 'all', page: 2, page_size: 2000 })
  })

  it('does not request another page when the first response is complete', async () => {
    const fetchPage = vi.fn().mockResolvedValue({ data: { data: [{ id: 'one' }], total_count: 1 } })
    expect((await loadAllPokedexCards(fetchPage, { pokedex_entry_id: '26:alola' })).data).toHaveLength(1)
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })

  it('reports an incomplete result if the server repeats a page', async () => {
    const fetchPage = vi.fn().mockResolvedValue({ data: { data: [{ id: 'one' }], total_count: 2 } })
    await expect(loadAllPokedexCards(fetchPage, { dex_id: 25 })).rejects.toThrow('Could not load all Pokémon cards')
  })
})

import { describe, expect, it, vi } from 'vitest'
import { invalidateCardState, invalidateChecklistState } from './queryInvalidation'

describe('checklist ownership updates', () => {
  it('refreshes the checklist, every Pokédex view, and tracked language filters', async () => {
    const invalidateQueries = vi.fn().mockResolvedValue(undefined)
    await invalidateChecklistState({ invalidateQueries })
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['checklists'] })
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['pokedex'] })
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['tcgdex-filter-languages'] })
  })
})

describe('invalidateCardState', () => {
  it('refreshes card tile views and the active set checklist without global invalidation', () => {
    const invalidateQueries = vi.fn()
    invalidateCardState({ invalidateQueries }, { setId: 'sv1_en' })
    expect(invalidateQueries).toHaveBeenCalledTimes(7)
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['printing-detail-tags'] })
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['set-checklist', 'sv1_en'] })
  })

  it('refreshes every cached set checklist when the mutation has no set context', () => {
    const invalidateQueries = vi.fn()
    invalidateCardState({ invalidateQueries })
    expect(invalidateQueries).toHaveBeenCalledTimes(7)

    const checklistCall = invalidateQueries.mock.calls.find(
      ([filters]) => typeof filters.predicate === 'function'
        && filters.predicate({ queryKey: ['set-checklist', 'sv1_en'] })
    )
    expect(checklistCall).toBeTruthy()
    expect(checklistCall[0].predicate({ queryKey: ['card-search'] })).toBe(false)
  })
})

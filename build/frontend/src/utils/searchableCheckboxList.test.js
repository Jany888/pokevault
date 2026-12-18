import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CHECKBOX_SEARCH_THRESHOLD,
  defaultCheckboxSearchText,
  filterCheckboxOptions,
  shouldShowCheckboxSearch,
} from './searchableCheckboxList'

describe('searchableCheckboxList', () => {
  it('shows search bar only at 6 or more options by default', () => {
    expect(DEFAULT_CHECKBOX_SEARCH_THRESHOLD).toBe(6)
    expect(shouldShowCheckboxSearch(0)).toBe(false)
    expect(shouldShowCheckboxSearch(5)).toBe(false)
    expect(shouldShowCheckboxSearch(6)).toBe(true)
    expect(shouldShowCheckboxSearch(20)).toBe(true)
  })

  it('filters string and object options case-insensitively', () => {
    const strings = ['Basic', 'Stage 1', 'Stage 2', 'VMAX', 'EX', 'Trainer']
    expect(filterCheckboxOptions(strings, 'stage')).toEqual(['Stage 1', 'Stage 2'])
    expect(filterCheckboxOptions(strings, '  ')).toEqual(strings)

    const objects = [
      { code: 'en', name: 'English' },
      { code: 'ja', name: 'Japanese' },
      { code: 'de', name: 'German' },
    ]
    expect(filterCheckboxOptions(objects, 'ja')).toEqual([{ code: 'ja', name: 'Japanese' }])
    expect(filterCheckboxOptions(objects, 'ger')).toEqual([{ code: 'de', name: 'German' }])
    expect(defaultCheckboxSearchText(objects[0])).toContain('English')
  })
})

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import SearchableSelect, { shouldCloseDropdownOnBlur } from './SearchableSelect'

describe('SearchableSelect scrollbar-safe blur guard', () => {
  it('never closes on blur when relatedTarget is null (native scrollbar click/drag)', () => {
    const insideNode = {}
    const outsideNode = {}
    const container = { contains: target => target === insideNode }

    expect(shouldCloseDropdownOnBlur(container, null)).toBe(false)
    expect(shouldCloseDropdownOnBlur(container, undefined)).toBe(false)
    expect(shouldCloseDropdownOnBlur(container, insideNode)).toBe(false)
    expect(shouldCloseDropdownOnBlur(container, outsideNode)).toBe(true)
  })

  it('renders accessible combobox trigger markup for any option list', () => {
    const html = renderToStaticMarkup(createElement(SearchableSelect, {
      label: 'Official set',
      value: 'sv3',
      options: [
        { value: '', label: 'All sets' },
        { value: 'sv3', label: 'Obsidian Flames' },
      ],
      onChange: () => {},
    }))
    expect(html).toContain('aria-haspopup="listbox"')
    expect(html).toContain('Obsidian Flames')
  })
})

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import SearchableSelect, { shouldCloseDropdownOnBlur } from './SearchableSelect'
import { computeDropdownScrollbarMetrics } from './ScrollableDropdownList'

describe('SearchableSelect scrollbar-safe blur guard', () => {
  it('never closes on blur when relatedTarget is null (scrollbar click/drag)', () => {
    const insideNode = {}
    const outsideNode = {}
    const container = { contains: target => target === insideNode }

    expect(shouldCloseDropdownOnBlur(container, null)).toBe(false)
    expect(shouldCloseDropdownOnBlur(container, undefined)).toBe(false)
    expect(shouldCloseDropdownOnBlur(container, insideNode)).toBe(false)
    expect(shouldCloseDropdownOnBlur(container, outsideNode)).toBe(true)
  })

  it('computes accurate draggable thumb size and position for ScrollableDropdownList', () => {
    // Non-scrollable list hides custom slider
    expect(computeDropdownScrollbarMetrics({ scrollHeight: 180, clientHeight: 240, scrollTop: 0, trackHeight: 240 }).scrollable).toBe(false)

    // Scrollable list computes >= 36px thumb height and moves linearly from top to bottom
    const atTop = computeDropdownScrollbarMetrics({ scrollHeight: 1000, clientHeight: 240, scrollTop: 0, trackHeight: 240 })
    expect(atTop.scrollable).toBe(true)
    expect(atTop.thumbHeight).toBeGreaterThanOrEqual(36)
    expect(atTop.thumbTop).toBe(4)

    const atBottom = computeDropdownScrollbarMetrics({ scrollHeight: 1000, clientHeight: 240, scrollTop: 760, trackHeight: 240 })
    expect(atBottom.thumbTop).toBeGreaterThan(atTop.thumbTop + 100)
    expect(atBottom.thumbTop + atBottom.thumbHeight).toBeLessThanOrEqual(240 - 4)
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

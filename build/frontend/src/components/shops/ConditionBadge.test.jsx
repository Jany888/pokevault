import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import ConditionBadge, { CONDITION_SCALE, getConditionMeta } from './ConditionBadge'

describe('ConditionBadge', () => {
  it('defines the full 7-tier color-coded condition scale in best-to-worst order', () => {
    expect(CONDITION_SCALE.map(item => item.code)).toEqual(['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO'])
    const colors = new Set(CONDITION_SCALE.map(item => item.badgeClass))
    expect(colors.size).toBe(7)
  })

  it('renders an accessible color-coded badge with scale tooltip trigger', () => {
    const html = renderToStaticMarkup(createElement(ConditionBadge, { condition: 'NM' }))
    expect(html).toContain('NM')
    expect(html).toContain('aria-label="Condition NM (Near Mint) — show condition scale"')
    expect(html).toContain('text-emerald-300')
  })

  it('renders nothing when no condition is provided and falls back safely for unknown codes', () => {
    expect(renderToStaticMarkup(createElement(ConditionBadge, { condition: null }))).toBe('')
    expect(getConditionMeta('CUSTOM').code).toBe('CUSTOM')
  })
})

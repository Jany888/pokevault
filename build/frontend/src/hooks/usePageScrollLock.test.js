import { describe, expect, it } from 'vitest'
import { lockPageScroll } from './usePageScrollLock'

function style(values = {}) {
  const properties = new Map(Object.entries(values).map(([key, value]) => [key, [value, '']]))
  return {
    getPropertyValue: key => properties.get(key)?.[0] || '',
    getPropertyPriority: key => properties.get(key)?.[1] || '',
    setProperty: (key, value, priority = '') => properties.set(key, [value, priority]),
    removeProperty: key => properties.delete(key),
  }
}

describe('page scroll locks', () => {
  it('keeps nested overlays locked even when their parent closes first', () => {
    const doc = { documentElement: { style: style() }, body: { style: style() } }
    const parent = lockPageScroll(doc), preview = lockPageScroll(doc)
    parent()
    expect(doc.body.style.getPropertyValue('overflow')).toBe('hidden')
    expect(doc.documentElement.style.getPropertyValue('overscroll-behavior')).toBe('none')
    preview()
    expect(doc.body.style.getPropertyValue('overflow')).toBe('')
    expect(doc.documentElement.style.getPropertyValue('overflow')).toBe('')
  })

  it('restores existing inline styles only after the final overlay closes', () => {
    const doc = { documentElement: { style: style({ overflow: 'auto' }) }, body: { style: style({ overflow: 'scroll', 'overscroll-behavior': 'contain' }) } }
    doc.body.style.setProperty('overflow', 'scroll', 'important')
    const parent = lockPageScroll(doc), child = lockPageScroll(doc)
    child(); child()
    expect(doc.body.style.getPropertyValue('overflow')).toBe('hidden')
    parent()
    expect(doc.body.style.getPropertyValue('overflow')).toBe('scroll')
    expect(doc.body.style.getPropertyPriority('overflow')).toBe('important')
    expect(doc.body.style.getPropertyValue('overscroll-behavior')).toBe('contain')
    expect(doc.documentElement.style.getPropertyValue('overflow')).toBe('auto')
  })
})

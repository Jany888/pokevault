import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import CollectionProgress, { collectionProgress } from './CollectionProgress'

describe('collected copy progress', () => {
  it('counts partial copies proportionally', () => {
    const progress = collectionProgress(1, 3)
    expect(progress.percent).toBeCloseTo(33.333333)
    expect(progress.label).toBe('33.3')
    expect(progress.complete).toBe(false)
  })

  it('keeps an empty list at zero rather than claiming completion', () => {
    expect(collectionProgress(0, 0)).toMatchObject({ percent: 0, label: '0', complete: false })
    expect(collectionProgress(undefined, undefined)).toMatchObject({ percent: 0, complete: false })
  })

  it('only displays 100 percent when all copies are collected', () => {
    expect(collectionProgress(9999, 10000)).toMatchObject({ label: '99.9', complete: false })
    expect(collectionProgress(10, 10)).toMatchObject({ percent: 100, label: '100', complete: true })
    expect(collectionProgress(1, 100000).label).toBe('<0.1')
  })

  it('exposes a named percentage and copy counts for assistive technology', () => {
    const markup = renderToStaticMarkup(createElement(CollectionProgress, {
      name: 'My Binder', ownedQuantity: 2, requiredQuantity: 4,
    }))
    expect(markup).toContain('role="progressbar"')
    expect(markup).toContain('aria-label="My Binder collection progress"')
    expect(markup).toContain('aria-valuenow="50"')
    expect(markup).toContain('2 of 4 copies collected (50%)')
  })

  it('supports a compact count label and hover title in place of Collected', () => {
    const markup = renderToStaticMarkup(createElement(CollectionProgress, {
      name: 'Delta Reign',
      ownedQuantity: 216,
      requiredQuantity: 228,
      label: '216 / 228',
      labelTitle: '216/228 variants collected · 1158 owned copies',
    }))
    expect(markup).toContain('216 / 228')
    expect(markup).toContain('94.7%')
    expect(markup).toContain('title="216/228 variants collected · 1158 owned copies"')
    expect(markup).not.toContain('>Collected<')
  })
})

import { describe, expect, it } from 'vitest'
import { getDefaultCoverPhysicalSizeMm, planCoverPdfTiles } from './binderArtworkPdf'

describe('planCoverPdfTiles orientation and balanced tiling', () => {
  it('auto-rotates a 3x3 binder (240x305 mm) on A4 to 2 Landscape pages (1x2) with balanced slices and 5mm overlap', () => {
    const { widthMm, heightMm } = getDefaultCoverPhysicalSizeMm(3, 3)
    const plan = planCoverPdfTiles(widthMm, heightMm, 'a4', 'actual', { orientation: 'auto', overlapMm: 5 })

    expect(plan.orientation).toBe('landscape')
    expect(plan.pageWidthMm).toBe(297)
    expect(plan.pageHeightMm).toBe(210)
    expect(plan.cols).toBe(1)
    expect(plan.rows).toBe(2)
    expect(plan.pages).toHaveLength(2)
    expect(plan.overlapMm).toBe(5)

    // Both halves have identical balanced 155 mm height (155 + 155 - 5 overlap = 305 mm)
    expect(plan.pages[0].drawWMm).toBe(240)
    expect(plan.pages[0].drawHMm).toBe(155)
    expect(plan.pages[0].overlapTopMm).toBe(0)
    expect(plan.pages[0].overlapBottomMm).toBe(5)

    expect(plan.pages[1].drawWMm).toBe(240)
    expect(plan.pages[1].drawHMm).toBe(155)
    expect(plan.pages[1].overlapTopMm).toBe(5)
    expect(plan.pages[1].overlapBottomMm).toBe(0)
    expect(plan.pages[1].srcYFrac * heightMm).toBeCloseTo(150, 2)
  })

  it('produces flush 152.5 mm balanced halves when overlapMm is 0', () => {
    const plan = planCoverPdfTiles(240, 305, 'a4', 'actual', { orientation: 'auto', overlapMm: 0 })
    expect(plan.orientation).toBe('landscape')
    expect(plan.pages).toHaveLength(2)
    expect(plan.overlapMm).toBe(0)
    expect(plan.pages[0].drawHMm).toBe(152.5)
    expect(plan.pages[1].drawHMm).toBe(152.5)
    expect(plan.pages[1].srcYFrac * 305).toBeCloseTo(152.5, 2)
  })

  it('keeps 2x2 (165x215 mm) on 1 Portrait page and 4x4 (325x405 mm) on 4 Portrait pages instead of 6 Landscape pages', () => {
    const small = planCoverPdfTiles(165, 215, 'a4', 'actual', { orientation: 'auto', overlapMm: 5 })
    expect(small.orientation).toBe('portrait')
    expect(small.pages).toHaveLength(1)
    expect(small.overlapMm).toBe(0)

    const large = planCoverPdfTiles(325, 405, 'a4', 'actual', { orientation: 'auto', overlapMm: 5 })
    expect(large.orientation).toBe('portrait')
    expect(large.cols).toBe(2)
    expect(large.rows).toBe(2)
    expect(large.pages).toHaveLength(4)
  })

  it('respects manual Portrait and Landscape overrides', () => {
    const forcedPortrait = planCoverPdfTiles(240, 305, 'a4', 'actual', { orientation: 'portrait', overlapMm: 5 })
    expect(forcedPortrait.orientation).toBe('portrait')
    expect(forcedPortrait.cols).toBe(2)
    expect(forcedPortrait.rows).toBe(2)
    expect(forcedPortrait.pages).toHaveLength(4)

    const forcedLandscape = planCoverPdfTiles(165, 215, 'a4', 'actual', { orientation: 'landscape', overlapMm: 5 })
    expect(forcedLandscape.orientation).toBe('landscape')
    expect(forcedLandscape.pages).toHaveLength(2)
  })

  it('auto-matches cover aspect ratio in Fit to 1 Page mode', () => {
    const tall = planCoverPdfTiles(240, 305, 'a4', 'fit', { orientation: 'auto' })
    expect(tall.orientation).toBe('portrait')
    expect(tall.pages).toHaveLength(1)

    const wide = planCoverPdfTiles(320, 220, 'a4', 'fit', { orientation: 'auto' })
    expect(wide.orientation).toBe('landscape')
    expect(wide.pages).toHaveLength(1)
  })
})

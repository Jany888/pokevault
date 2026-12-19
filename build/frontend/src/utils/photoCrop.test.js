import { describe, expect, it } from 'vitest'
import {
  CARD_ASPECT_RATIO,
  clampCropRect,
  createDefaultCardCrop,
  getRotatedDimensions,
  moveCropRect,
  normalizeRotation,
  resizeCropRect,
} from './photoCrop'

describe('photoCrop geometry utilities', () => {
  it('normalizes arbitrary rotations to 0, 90, 180, or 270 degrees', () => {
    expect(normalizeRotation(0)).toBe(0)
    expect(normalizeRotation(-90)).toBe(270)
    expect(normalizeRotation(450)).toBe(90)
    expect(normalizeRotation(180)).toBe(180)
  })

  it('swaps width and height on 90 and 270 degree rotations', () => {
    expect(getRotatedDimensions(1200, 900, 0)).toEqual({ width: 1200, height: 900 })
    expect(getRotatedDimensions(1200, 900, 90)).toEqual({ width: 900, height: 1200 })
    expect(getRotatedDimensions(1200, 900, 180)).toEqual({ width: 1200, height: 900 })
    expect(getRotatedDimensions(1200, 900, 270)).toEqual({ width: 900, height: 1200 })
  })

  it('creates a centered 63:88 card crop inside wide and tall images', () => {
    const wide = createDefaultCardCrop(1600, 1200, 0.86)
    expect(wide.height).toBeCloseTo(0.86, 4)
    expect((wide.width * 1600) / (wide.height * 1200)).toBeCloseTo(CARD_ASPECT_RATIO, 3)
    expect(wide.x + wide.width / 2).toBeCloseTo(0.5, 4)

    const tall = createDefaultCardCrop(800, 1600, 0.86)
    expect(tall.width).toBeCloseTo(0.86, 4)
    expect((tall.width * 800) / (tall.height * 1600)).toBeCloseTo(CARD_ASPECT_RATIO, 3)
  })

  it('clamps pan and corner resize within [0, 1] bounds while preserving card aspect when locked', () => {
    const start = createDefaultCardCrop(1000, 1000, 0.6)
    const moved = moveCropRect(start, 2, -2)
    expect(moved.x + moved.width).toBeCloseTo(1, 5)
    expect(moved.y).toBe(0)

    const resized = resizeCropRect(start, 'se', 0.1, 0.05, { lockAspect: true, containerAspect: 1 })
    expect(resized.width / resized.height).toBeCloseTo(CARD_ASPECT_RATIO, 3)
    expect(resized.x).toBeCloseTo(start.x, 5)
    expect(resized.y).toBeCloseTo(start.y, 5)

    const clamped = clampCropRect({ x: -0.5, y: 0.95, width: 0.5, height: 0.5 })
    expect(clamped.x).toBe(0)
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(1.0001)
  })
})

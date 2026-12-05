import { describe, expect, it } from 'vitest'
import { detailSwipeDirection } from './useDetailSwipe'

describe('card detail swipe gestures', () => {
  it('navigates intentional horizontal swipes in either direction', () => {
    expect(detailSwipeDirection({ dx: -120, dy: 15, elapsed: 250 })).toBe('next')
    expect(detailSwipeDirection({ dx: 90, dy: -10, elapsed: 400 })).toBe('previous')
  })
  it('ignores scrolling, short movements, long presses and multiple fingers', () => {
    for (const gesture of [{ dx: -100, dy: 100, elapsed: 100 }, { dx: 20, dy: 0, elapsed: 100 },
      { dx: 100, dy: 0, elapsed: 1500 }, { dx: -100, dy: 0, elapsed: 100, multiple: true }]) expect(detailSwipeDirection(gesture)).toBeNull()
  })
})

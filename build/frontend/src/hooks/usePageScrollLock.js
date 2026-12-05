import { useLayoutEffect } from 'react'

const locks = new WeakMap()
const properties = ['overflow', 'overflow-x', 'overflow-y', 'overscroll-behavior', 'overscroll-behavior-x', 'overscroll-behavior-y']

/** Cooperating dialogs keep the page locked until the last overlay closes. */
export function lockPageScroll(doc) {
  let state = locks.get(doc)
  if (!state) {
    const styles = [doc.documentElement.style, doc.body.style]
    state = { count: 0, saved: styles.map(style => ({ style, values: properties.map(name => [name, style.getPropertyValue(name), style.getPropertyPriority(name)]) })) }
    locks.set(doc, state)
    for (const style of styles) {
      style.setProperty('overflow', 'hidden')
      style.setProperty('overscroll-behavior', 'none')
    }
  }
  state.count++
  let released = false
  return () => {
    if (released) return
    released = true
    if (--state.count) return
    for (const { style, values } of state.saved) for (const [name, value, priority] of values) {
      if (value) style.setProperty(name, value, priority)
      else style.removeProperty(name)
    }
    locks.delete(doc)
  }
}

export function usePageScrollLock(enabled = true) {
  useLayoutEffect(() => {
    if (!enabled || typeof document === 'undefined') return
    return lockPageScroll(document)
  }, [enabled])
}

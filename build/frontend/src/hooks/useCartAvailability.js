import { useEffect, useState } from 'react'
import { cartItemKey, readCartAvailabilityCounts, writeCartAvailabilityCounts } from '../utils/shoppingCart'
import { logFeatureEvent } from '../api/client'

const CHANGE_EVENT = 'pokevault-cart-availability'

function deviceStorage() {
  try { return window.localStorage } catch { return null }
}

/** Availability belongs to this browser and cart, never to server inventory. */
export function useCartAvailability(scope, items, { prune = true } = {}) {
  const [state, setState] = useState(() => ({ scope, counts: readCartAvailabilityCounts(deviceStorage(), scope) }))
  const counts = state.scope === scope ? state.counts : readCartAvailabilityCounts(deviceStorage(), scope)
  const keys = Object.keys(counts)
  const itemKeys = items.map(cartItemKey)
  const quantities = Object.fromEntries(items.map(item => [cartItemKey(item), item.quantity]))
  const signature = JSON.stringify(quantities)
  useEffect(() => {
    const load = () => setState(previous => previous.scope === scope && previous.temporary ? previous : ({ scope, counts: readCartAvailabilityCounts(deviceStorage(), scope, previous.scope === scope ? previous.counts : {}) }))
    load()
    window.addEventListener('storage', load)
    window.addEventListener(CHANGE_EVENT, load)
    return () => { window.removeEventListener('storage', load); window.removeEventListener(CHANGE_EVENT, load) }
  }, [scope])
  useEffect(() => {
    if (!prune) return
    const allowed = new Set(itemKeys)
    setState(previous => {
      const current = previous.scope === scope ? previous.counts : readCartAvailabilityCounts(deviceStorage(), scope)
      const next = Object.fromEntries(Object.entries(current).filter(([key]) => allowed.has(key)).map(([key, count]) => [key, count === true ? quantities[key] : Math.min(count, quantities[key])]))
      if (JSON.stringify(next) === JSON.stringify(current) && previous.scope === scope) return previous
      const saved = writeCartAvailabilityCounts(deviceStorage(), scope, next)
      return { scope, counts: next, temporary: !saved }
    })
  }, [scope, signature, prune])
  const updateMarks = mutate => {
    logFeatureEvent('cart', 'changed')
    const current = { ...(state.scope === scope && state.temporary ? counts : readCartAvailabilityCounts(deviceStorage(), scope, counts)) }
    mutate(current)
    const next = Object.fromEntries(Object.entries(current).filter(([key, value]) => value > 0 && (!prune || itemKeys.includes(key))))
    const saved = writeCartAvailabilityCounts(deviceStorage(), scope, next)
    setState({ scope, counts: next, temporary: !saved })
    if (saved) window.dispatchEvent(new Event(CHANGE_EVENT))
  }
  const setQuantity = (key, value) => updateMarks(current => { current[key] = Math.max(0, Math.min(quantities[key] ?? 1, Math.trunc(Number(value) || 0))) })
  const toggle = key => updateMarks(current => { if (current[key]) delete current[key]; else current[key] = 1 })
  const markMany = (selected, available) => updateMarks(current => { selected.forEach(key => { if (available) current[key] = quantities[key] ?? 1; else delete current[key] }) })
  return { items: items.map(item => {
    const count = counts[cartItemKey(item)]
    const quantity = count === true ? item.quantity : Math.min(item.quantity, count || 0)
    return { ...item, available: quantity > 0, available_quantity: quantity }
  }), keys, toggle, markMany, setQuantity }
}

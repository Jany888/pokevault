const KEY = 'pokevault:cart-history:v1'
const EVENT = 'pokevault-cart-history'

export function readCartHistory(storage, now = Date.now()) {
  try {
    storage ||= window.localStorage
    const records = JSON.parse(storage.getItem(KEY) || '[]')
    return Array.isArray(records) ? records.filter(row => /^[A-Za-z0-9_-]{32}$/.test(row?.token) && (!row.expires_at || Date.parse(row.expires_at) > now)).slice(0, 100) : []
  } catch { return [] }
}

export function rememberCart(token, data, storage) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return
  try {
    storage ||= window.localStorage
    const previous = readCartHistory(storage)
    const saved = previous.find(row => row.token === token) || {}
    const items = data.items
    const record = { ...saved, token, editable: Boolean(data.editable), creator_type: data.creator_type || saved.creator_type || 'guest',
      created_at: data.created_at || saved.created_at || new Date().toISOString(), expires_at: data.expires_at ?? saved.expires_at ?? null,
      last_opened_at: new Date().toISOString(), quantity: Array.isArray(items) ? items.reduce((sum, item) => sum + item.quantity, 0) : saved.quantity || 0,
      entry_count: Array.isArray(items) ? items.length : saved.entry_count || 0 }
    storage.setItem(KEY, JSON.stringify([record, ...previous.filter(row => row.token !== token)].slice(0, 100)))
    window.dispatchEvent(new Event(EVENT))
  } catch { /* Sharing still works if browser history storage is unavailable. */ }
}

export function subscribeCartHistory(listener) {
  window.addEventListener(EVENT, listener)
  window.addEventListener('storage', listener)
  return () => { window.removeEventListener(EVENT, listener); window.removeEventListener('storage', listener) }
}

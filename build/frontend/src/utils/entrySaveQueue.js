/** Coalesce absolute quantity edits; serialize saves for each entry. */
export function createEntrySaveQueue({ save, onSaved, onError, onIdle, delay = 1500 }) {
  const rows = new Map()
  const listeners = new Set()
  let snapshot = { drafts: {}, pending: 0, saving: 0, failed: 0 }
  const publish = () => {
    snapshot = {
      drafts: Object.fromEntries([...rows].map(([id, row]) => [id, { ...row.changes }])),
      pending: rows.size,
      saving: [...rows.values()].filter(row => row.saving).length,
      failed: [...rows.values()].filter(row => row.error).length,
    }
    listeners.forEach(listener => listener())
  }
  const schedule = (id, row) => {
    clearTimeout(row.timer)
    row.timer = setTimeout(() => synchronize(id), Math.max(0, row.due - Date.now()))
  }
  const synchronize = id => {
    const row = rows.get(id)
    if (!row) return Promise.resolve()
    if (row.saving) return row.promise
    clearTimeout(row.timer)
    row.saving = true
    row.error = null
    const revision = row.revision
    const updates = { ...row.changes }
    row.promise = Promise.resolve().then(() => save(id, updates)).then(result => {
      onSaved?.(id, result)
      if (row.revision === revision) rows.delete(id)
      else {
        row.changes = Object.fromEntries(Object.entries(row.changes).filter(([key, value]) => result[key] !== value))
        if (!Object.keys(row.changes).length) rows.delete(id)
      }
    }).catch(error => {
      if (row.revision === revision) {
        row.error = error
        onError?.(error)
      }
    }).finally(() => {
      row.saving = false
      row.promise = null
      if (rows.has(id) && !row.error) schedule(id, row)
      const wasPending = snapshot.pending > 0
      publish()
      if (wasPending && !rows.size) onIdle?.()
    })
    publish()
    return row.promise
  }
  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot: () => snapshot,
    enqueue(id, updates) {
      const row = rows.get(id) || { changes: {}, revision: 0, saving: false }
      row.changes = { ...row.changes, ...updates }
      row.revision += 1
      row.error = null
      row.due = Date.now() + delay
      rows.set(id, row)
      schedule(id, row)
      publish()
    },
    async flush() {
      rows.forEach(row => { row.error = null; clearTimeout(row.timer) })
      // A newer edit can arrive during a request. Flush that revision too.
      while ([...rows.values()].some(row => !row.error)) {
        await Promise.all([...rows].filter(([, row]) => !row.error).map(([id]) => synchronize(id)))
      }
      return rows.size === 0
    },
  }
}

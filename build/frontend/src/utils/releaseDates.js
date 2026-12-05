const numbers = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

export function normalizeReleaseDate(value) {
  const match = typeof value === 'string' && value.trim().match(/^\d{4}-\d{2}-\d{2}(?=$|T)/)
  if (!match) return null
  const parsed = new Date(`${match[0]}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === match[0] ? match[0] : null
}

export function cardReleaseDate(card = {}) {
  return normalizeReleaseDate(card.set_ref?.release_date || card.set?.release_date || card.set?.releaseDate || card.set_release_date)
}

export function formatReleaseDate(value) {
  const date = normalizeReleaseDate(value)
  return date ? new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`)) : null
}

/** Unknown dates/numbers stay last. Only compare card numbers within one set. */
export function compareCardRelease(a, b, direction = 'desc') {
  const dateA = cardReleaseDate(a), dateB = cardReleaseDate(b)
  if (Boolean(dateA) !== Boolean(dateB)) return dateA ? -1 : 1
  const sign = direction === 'asc' ? 1 : -1
  if (dateA && dateA !== dateB) return sign * dateA.localeCompare(dateB)
  const setA = `${a.set_id || a.set_ref?.tcg_set_id || a.set_ref?.id || a.set?.id || ''}:${a.lang || ''}`
  const setB = `${b.set_id || b.set_ref?.tcg_set_id || b.set_ref?.id || b.set?.id || ''}:${b.lang || ''}`
  if (setA !== setB) return numbers.compare(setA, setB)
  const numberA = String(a.number ?? a.localId ?? '').trim()
  const numberB = String(b.number ?? b.localId ?? '').trim()
  if (Boolean(numberA) !== Boolean(numberB)) return numberA ? -1 : 1
  return sign * numbers.compare(numberA, numberB) || String(a.id || '').localeCompare(String(b.id || ''))
}

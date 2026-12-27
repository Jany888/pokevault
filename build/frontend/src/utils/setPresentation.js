/** Format a catalogue date in the app locale without shifting its calendar month. */
export function formatSetReleaseDate(value, language = 'en') {
  if (!value) return ''
  const date = new Date(`${value}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return value
  const options = { month: 'short', year: 'numeric', timeZone: 'UTC' }
  try { return date.toLocaleDateString(language || 'en', options) }
  catch { return date.toLocaleDateString('en', options) }
}

/**
 * TCGCollector-style series priority:
 * 0 = mainline TCG eras (sorted chronologically by newest/oldest release date)
 * 1..5 = special / promo / side series placed at the bottom (Play! Pokémon, POP, Misc, McDonald's, World Championships Decks, Topps)
 */
export function collectionSeriesPriority(series) {
  const value = String(series || '').trim()
  if (!value) return 2
  if (/topps|non-?tcg/i.test(value)) return 5
  if (/world\s*championship|\bwc\s*deck/i.test(value)) return 4
  if (/mcdonald/i.test(value)) return 3
  if (/^pop\b|play!\s*pok[eé]mon|prize\s*pack/i.test(value)) return 1
  if (/miscellaneous|^other\b|battle\s*academy|my\s*first\s*battle|trick\s*or\s*trade|trading\s*card\s*game\s*classic/i.test(value)) return 2
  return 0
}

function releaseTimestamp(value) {
  if (!value) return null
  const ms = Date.parse(`${value}T00:00:00Z`)
  return Number.isNaN(ms) ? null : ms
}

function compareReleaseDates(leftDate, rightDate, sort = 'release_desc') {
  const left = releaseTimestamp(leftDate)
  const right = releaseTimestamp(rightDate)
  if (left == null && right == null) return 0
  if (left == null) return 1
  if (right == null) return -1
  return sort === 'release_asc' ? left - right : right - left
}

/** Sort official collections like TCGCollector: mainline eras first, special/promo/McDonald's/WC Decks at the bottom. */
export function sortCollectionsLikeTcgCollector(items = [], sort = 'release_desc') {
  return [...items].sort((left, right) => {
    const tierDiff = collectionSeriesPriority(left.series) - collectionSeriesPriority(right.series)
    if (tierDiff !== 0) return tierDiff
    const dateDiff = compareReleaseDates(left.release_date, right.release_date, sort)
    if (dateDiff !== 0) return dateDiff
    return String(left.name || '').localeCompare(String(right.name || ''))
  })
}

/** Group official collections by series in TCGCollector order with sets sorted chronologically inside each series. */
export function groupCollectionsBySeries(items = [], sort = 'release_desc') {
  const byName = new Map()
  for (const item of items) {
    const seriesName = item.series || 'Other Series'
    let group = byName.get(seriesName)
    if (!group) {
      group = {
        name: seriesName,
        priority: collectionSeriesPriority(item.series),
        items: [],
        completedSets: 0,
        anchorDate: null,
      }
      byName.set(seriesName, group)
    }
    group.items.push(item)
    const checklist = item.checklist
    if (checklist?.required_quantity > 0 && (checklist.collected_quantity ?? checklist.owned_quantity) >= checklist.required_quantity) {
      group.completedSets += 1
    }
  }

  const groups = [...byName.values()]
  for (const group of groups) {
    group.items.sort((left, right) => {
      const dateDiff = compareReleaseDates(left.release_date, right.release_date, sort)
      if (dateDiff !== 0) return dateDiff
      return String(left.name || '').localeCompare(String(right.name || ''))
    })
    group.anchorDate = group.items.find(item => releaseTimestamp(item.release_date) != null)?.release_date || null
  }

  groups.sort((left, right) => {
    const tierDiff = left.priority - right.priority
    if (tierDiff !== 0) return tierDiff
    const dateDiff = compareReleaseDates(left.anchorDate, right.anchorDate, sort)
    if (dateDiff !== 0) return dateDiff
    return left.name.localeCompare(right.name)
  })
  return groups
}

/** Helpers for organizing and filtering Binder Planner artworks by single group/folder. */

export function normalizeArtworkGroup(value) {
  const cleaned = String(value ?? '').trim()
  return cleaned || null
}

export function extractArtworkGroups(artworks = []) {
  const set = new Set()
  for (const art of artworks) {
    const group = normalizeArtworkGroup(art?.group)
    if (group) set.add(group)
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
}

export function groupArtworksForSelect(artworks = []) {
  const byGroup = new Map()
  const ungrouped = []
  for (const art of artworks) {
    const group = normalizeArtworkGroup(art?.group)
    if (!group) {
      ungrouped.push(art)
    } else {
      if (!byGroup.has(group)) byGroup.set(group, [])
      byGroup.get(group).push(art)
    }
  }
  const grouped = Array.from(byGroup.entries())
    .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .map(([group, items]) => ({ group, items }))
  return { grouped, ungrouped }
}

export function filterArtworks(artworks = [], { group = 'all', query = '' } = {}) {
  const needle = String(query || '').trim().toLowerCase()
  return artworks.filter(art => {
    const artGroup = normalizeArtworkGroup(art?.group)
    if (group === 'ungrouped' && artGroup !== null) return false
    if (group !== 'all' && group !== 'ungrouped' && artGroup !== group) return false
    if (!needle) return true
    return (
      String(art?.name || '').toLowerCase().includes(needle)
      || String(artGroup || '').toLowerCase().includes(needle)
    )
  })
}

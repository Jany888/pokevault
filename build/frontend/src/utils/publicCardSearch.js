// Public catalogue adapter. Uses the app's normalization/number semantics,
// never its authenticated search endpoint or private collection metadata.
import { normalizeSearchText, textIncludes } from './textSearch'
import { cardNumberMatches } from './cardNumbers'
const cache = new Map()
async function read(path, signal) {
  if (cache.has(path)) return cache.get(path)
  const response = await fetch(path, { signal, credentials: 'omit' })
  if (!response.ok) throw Error('Public catalogue unavailable')
  const data = await response.json()
  if (!Array.isArray(data)) throw Error('Invalid public card index')
  cache.set(path, data)
  return data
}
export async function searchPublicCards(query, language, { signal, catalogueBase = '/catalogue' } = {}) {
  if (!['en', 'ja'].includes(language)) throw Error('Unsupported card language')
  const text = String(query || '').trim()
  if (!text) return []
  const cards = await read(`${catalogueBase}/${language}.json`, signal)
  const exact = cards.find(card => card.id === text)
  if (exact) return [exact]
  const codeNumber = text.match(/^([A-Za-z0-9]+)\s+(\d+)$/)
  if (codeNumber) {
    const code = codeNumber[1].toLowerCase()
    const members = cards.filter(card => [card.set?.id, card.set?.abbreviation].some(value => value?.toLowerCase() === code))
    if (members.length) {
      return members.filter(card => cardNumberMatches(card.localId, codeNumber[2]))
        .map(card => ({ ...card, matchingSetCode: codeNumber[1].toUpperCase() }))
        .sort((a, b) => a.id.localeCompare(b.id))
    }
    // The code resolves to no public set, so it is not a set reference. Fall
    // through to the name search below, which keeps card names that look
    // like a code-number pair reachable.
  }
  return cards.filter(card => textIncludes(card.name, text))
    .sort((a, b) => normalizeSearchText(a.name).localeCompare(normalizeSearchText(b.name)) || a.id.localeCompare(b.id))
}
export { normalizeSearchText, textIncludes }

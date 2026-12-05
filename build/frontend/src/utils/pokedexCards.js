export async function loadAllPokedexCards(fetchPage, params) {
  const first = (await fetchPage({ ...params, page: 1, page_size: 2000 })).data
  const cards = [...first.data]
  const seen = new Set(cards.map(card => card.id))
  for (let page = 2; cards.length < first.total_count; page += 1) {
    const result = (await fetchPage({ ...params, page, page_size: 2000 })).data
    const added = result.data.filter(card => !seen.has(card.id))
    if (!added.length) throw new Error('Could not load all Pokémon cards')
    added.forEach(card => seen.add(card.id))
    cards.push(...added)
  }
  return { ...first, data: cards }
}

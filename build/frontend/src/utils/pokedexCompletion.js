/** A Pokédex goal is complete only after its preferred card is explicitly marked owned. */
export function isPokedexComplete(entry) {
  return Boolean(entry?.preferred_card?.id && entry.ownership_override === true)
}

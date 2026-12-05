"""Recognize Collector printing categories without treating Pokémon Tools as Pokémon."""

# Collector's card-type field mixes the supertype with mechanics, artwork,
# regional forms, and ownership labels. Keep a closed vocabulary: looking for
# the word "Pokémon" would incorrectly include Trainer cards such as Tools.
_POKEMON_CATEGORIES = {
    "pokemon", "pokemon-ex", "pokemon-gx", "ultra beast",
    *(f"pokemon {suffix}" for suffix in (
        "sp", "ex", "ex (sv)", "ex (me)", "v", "vmax", "vstar", "v-union",
        "lv.x", "prime", "legend", "break", "☆", "δ", "◇",
    )),
    *(f"{prefix} pokemon" for prefix in (
        "full art", "trainer's", "dark", "light", "shining", "shiny", "radiant",
        "alolan", "galarian", "hisuian", "paldean", "crystal", "ancient", "future",
        "single strike", "rapid strike", "fusion strike",
    )),
}

# The scraper used to retain a comma after the first type link. Include those
# exact legacy values as well, since SQL metadata/backfill queries use this list.
POKEMON_SUPERTYPE_VALUES = tuple(sorted({
    category.replace("pokemon", spelling).replace("'", apostrophe) + punctuation
    for category in _POKEMON_CATEGORIES
    for spelling in ("pokemon", "pokémon")
    for apostrophe in ("'", "’")
    for punctuation in ("", ",")
}))


def is_pokemon_category(value, *, allow_missing=False):
    category = " ".join(str(value or "").split()).rstrip(",").strip().casefold()
    return category in POKEMON_SUPERTYPE_VALUES or allow_missing and not category

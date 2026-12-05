# National Pokédex view

PokeVault includes a National Pokédex in addition to its set-first
catalogue. It can preserve traditional species-level completion or track
supported Mega and regional forms independently.

## Completion model

**Grouped species** is the default and remains compatible with the original
completion model. Each selected card language has separate progress. A species
is **Owned** when a matching card in that language is owned. By default this
comes from Collections, Binders, and Decks; missing planned copies do not count.
Checklist state takes precedence over legacy inventory for tracked printings;
otherwise, legacy collection items remain readable.

Administrators can choose a **preferred card** for each entry and language. When
chosen, completion follows that printing instead of any card of the species.
The **Owned in ... Pokédex** checkbox can explicitly mark or clear it for this
Pokédex collection without changing other lists. Changing the target resets the
manual mark; clearing it restores automatic completion. Preferences and marks
are also separate between grouped and form modes. They use existing per-user
settings, so no schema migration or database recreation is needed. See
[the checklist ownership rules](CARD_LISTS.md#pokédex).

**Separate forms** derives exact entries in `cards.pokedex_entry_ids`. Base,
Mega, Alolan, Galarian, Hisuian, and Paldean entries are completed
independently. For example, `6:mega-x` is displayed as `#006-MX`; owning only
that card does not complete base Charizard in this mode. A mixed card such as
Raichu & Alolan Raichu can complete both `26` and `26:alola`.

Only form entries with at least one physical printing in the locally visible
catalogue participate in totals. A game form without a synced card therefore
cannot make the Pokédex impossible to complete.

A multi-Pokémon card can contain several mappings and counts toward every
species or form it genuinely depicts. Removing the final matching collection
item changes that entry back to **Missing**.

Condition, physical variant, printing-detail tags, purchase price, Binder/Deck
allocation, and owner-card photos do not change completion: one positive
collection quantity for a matching entry is sufficient.

## Data sources

- The bundled `backend/static/pokedex.json` contains National Dex #001–1025, English and German names, generation, region, and types. It is application code data, outside the persistent `/app/data` mount, so a new or existing host data folder cannot hide it.
- Full TCGdex card enrichment stores `dexId` as `cards.dex_ids`.
- Because TCGdex does not expose a reliable form field, PokeVault derives
  `cards.pokedex_entry_ids` using a versioned, curated form catalogue and
  multilingual name rules. Stable TCGdex card-ID overrides resolve legacy
  M-Charizard and M-Mewtwo printings whose names do not identify X or Y.
- The initial exact-form scope is Base, Mega, Alolan, Galarian, Hisuian, and
  Paldean. Gigantamax and other ambiguous transformations remain grouped until
  a reliable classification rule is added.
- If TCGdex omits `dexId` for a full Pokémon card, PokeVault conservatively infers the National Dex number from an exact English or German base species name, such as `Mega-Glurak Y-ex` -> `Glurak` -> `006`.
- TCGdex variant-level Cardmarket catalogue IDs are stored in `cards.cardmarket_products` without collapsing foil variants.

Set-card lists contain partial records. For an existing card, a brief sync may
update fields it actually returns, but a missing value does not erase saved
catalogue metadata. A successful full-card detail response is authoritative and
can update or clear those fields.

Each full sync enriches missing metadata first, then uses the remaining shared
request budget to refresh complete catalogue cards in a fair rotation. A card is
eligible for that refresh after 30 days; the queue is bounded by the existing
per-sync metadata limit. This allows upstream corrections to reach existing
rows without requesting full detail for the entire catalogue on every sync.
Scheduled metadata refreshes do not overwrite price fields or price-sync
attempts; those remain on the existing price-sync path.

A versioned metadata backfill is available to repair rows that may have lost
metadata under the older brief-row behavior. It
records completion in the `pokedex_metadata_backfill_completed` setting. Exact
form mappings are derived locally from existing card rows; only missing
upstream metadata is refetched. Collection rows are never rewritten. To retry
or inspect the backfill manually:

```bash
docker compose exec app \
  python -m scripts.backfill_pokedex_metadata --limit 5000
```

Repeat the manual command until `attempted` becomes `0`, or use `--refresh` to refetch selected catalogue rows.

## Image cache

Pokédex tiles display the preferred card when selected; otherwise they display
official Pokémon artwork. Detail headers also use official artwork. Click an
image on an overview tile to enlarge it; click the species name/status to open
its printings. The preferred-card thumbnail and every available printing's image
can also be enlarged. **Card details** opens all saved card metadata, including
the set, price, release date, and rules. Variant thumbnails inside the dialog
open their exact large artwork, including uploaded corrections.

Artwork is downloaded from the PokéAPI official-artwork mirror. Pixel sprites
and the Poké Ball are fallbacks if artwork cannot be loaded. Form routes resolve
to form-specific PokéAPI image IDs before using the same persistent cache:

```text
/app/data/pokedex-images/sprites/{dex_id}.png
/app/data/pokedex-images/artwork/{dex_id}.png
```

The sprite/artwork image endpoints accept ordinary browser image requests
without an Authorization header. They serve only built-in Pokémon imagery;
Pokédex preferences, ownership data, and updates still require administrator
authentication. This also allows proxy previews/PDFs to use the cached artwork.

The Compose bind mount is:

```yaml
- ./data/pokedex-images:/app/data/pokedex-images
```

Images are cached lazily on first request. To populate the complete species and
supported form cache ahead of time:

```bash
docker compose exec app \
  python -m scripts.cache_pokedex_images
```

Useful options:

```bash
python -m scripts.cache_pokedex_images --min 152 --max 386
python -m scripts.cache_pokedex_images --refresh
python -m scripts.cache_pokedex_images --delay 0.1
python -m scripts.cache_pokedex_images --kind artwork
```

The default command includes all curated form artwork IDs. Supplying `--min`
or `--max` limits the command to that National Pokédex species range.

The fetcher writes temporary files and atomically renames them, continues after individual failures, and reports missing/failed entries at the end.

Cached species/form images live in the host `data/pokedex-images/` directory,
not in SQLite. Preserve this directory when migrating to carry the downloaded
artwork; missing files can also be fetched lazily on the destination. Database
backups still include uploaded card corrections, which use separate storage.

## Proxy PDFs

Choose **Generate proxies** on the overview. Select exactly one generation from
the dropdown; all generations cannot be exported at once. Exports use the
current language and completion/form mode. The ownership dropdown includes
**Missing Pokémon**, **Owned Pokémon**, and **All cards**, with one proxy per
selected Pokédex entry and ownership taken from that Pokédex collection.

Choose Pokémon artwork as the placeholder or the preferred card image.
Entries without a usable preferred card use their own Pokémon artwork instead
of choosing a random printing. Pokémon names and National Dex/form numbers stay
on the proxy; preferred set/card numbers and the selected language are retained.
Every proxy can be previewed across numbered PDF pages and individually enlarged.
A4/Letter paper and 65 × 90 or 63 × 88 mm sizes match the shared checklist proxy
generator. Exporting never changes preferred cards or ownership.

## Routes

Frontend:

```text
/pokedex
/pokedex/{entry_id}
```

API:

```text
GET /api/pokedex
GET /api/pokedex/{entry_id}
GET /api/pokedex/images/sprites/{entry_id}.png
GET /api/pokedex/images/artwork/{entry_id}.png
GET /api/cards/search?dex_id={dex_id}
GET /api/cards/search?pokedex_entry_id={entry_id}
```

Numeric `entry_id` values preserve the original routes. Form entries use keys
such as `6:mega-x`. The overview supports `generation`, `region`, `status`,
`search`, `lang`, `mode=grouped|forms`, and
`form_family=all|base|mega|alola|galar|hisui|paldea`. Frontend mode,
generation, and form filters are stored in the URL so refresh, Back/Forward,
and list scroll restoration remain consistent.

The overview and detail pages use one selected card language from Settings,
preserved by the `lang` URL parameter. Detail pages load all result
pages, rather than stopping at the first 2000 cards, and share the overview's
resolver for brief imports without stored Pokédex numbers. Matching known card
names and rendering completion are local reads, without modifying the database.
Checklist changes invalidate cached overview, species, and card-list results.
TCG Collector detail imports read published Pokédex links, including every
species on a mixed card.

Interface names are always English: overview tiles, species headings, artwork
labels, and related-form links use the English name without a German secondary
label. This also applies to Japanese and other card-language collections and
to browsers with an old German display preference. Localized name aliases remain
internal matching data so existing cards keep resolving to the correct species.

`PUT /api/pokedex/{entry_id}?lang=en&mode=grouped` updates the authenticated
administrator's preferred card and/or ownership mark. The JSON body accepts
`preferred_card_id` (or `null` to clear it) and `owned` (`true`, `false`, or `null`
to return to automatic ownership). The endpoint validates card language,
visibility, and species/form membership. Read-only requests remain read-only;
saved goals survive database reopening and are included in SQLite snapshots.

The detail page shows related forms and can sort exact matching printings by the user's selected primary price in
either direction, owned first, Wishlist first, or set/card number. Card actions
reuse the normal shared card dialog and collection/Wishlist workflows.

## Cardmarket links

The overview and species pages use the full available page width. Desktop card
grids reserve at least 224 pixels per tile instead of squeezing extra columns
inside a fixed-width panel; phones retain two columns. Preferred images fill
their tile, and names/set details use the full card width before price and
variant tags. Known card metadata remains visible while artwork loads.

Specific card views prefer an exact public Cardmarket product redirect stored in `cardmarket_products`:

```text
https://www.cardmarket.com/en/Pokemon/Products?idProduct={product_id}
```

When no exact product ID is available, PokeVault opens a Pokémon-category Cardmarket search built from the card name, set abbreviation, and collector number.

## Wishlist export follow-up

The current schema intentionally exposes the metadata needed for a later “Export wishlist for Cardmarket” transfer assistant. Automated Cardmarket account login, wants-list synchronization, cart creation, and Shopping Wizard execution are not part of this change.

The original delivered scope and boundaries are preserved in the
[`POKEDEX_IMPLEMENTATION_BRIEF.md`](POKEDEX_IMPLEMENTATION_BRIEF.md) historical
brief. This document is the current operational reference.

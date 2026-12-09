# PokeVault: App and Home-Screen Overview

## Current Revision

PokeVault now treats official Collections, custom Binders, and Decks as
independent card-variant checklists. This guide describes the active screens,
not the earlier physical-inventory allocation workflow.

This is a fresh-app schema change. No legacy data migration is included. Do not
reuse an old database expecting automatic conversion, and do not delete stored
data as a migration shortcut. See [CARD_LISTS.md](CARD_LISTS.md) for the full
checklist rules.

## Access and Languages

- Home at `/` is the default page before and after login.
- There is one usable account: the administrator. Every change requires login.
- Guests can browse official Collections and read their card/variant statuses.
  They cannot edit ownership or browse private Binders and Decks.
- There is no registration, user switcher, leaderboard, or login-off mode.
- Existing extra accounts remain disabled rather than deleted.
- The website is English-only. Card/scanner language support remains
  multilingual, including Japanese, both Chinese variants, Korean, and Indonesian.
- Only English cards are downloaded by default. In Settings > Data & Sync >
  Card Download Languages, select Japanese, Chinese Simplified, Chinese
  Traditional, Korean, or Indonesian and use Download Selected Card Languages.
  The action saves the choice before starting synchronization; source coverage
  determines which cards, variants, images, and prices are available.
- Scanner label tests check UI text, not recognition models. Recognition and catalog
  language helpers are retained independently of website translation catalogs.

## Single-Container Deployment

The deployment uses exactly one application container named `pokevault`,
with Compose service name `app`. It contains nginx and the FastAPI backend with
SQLite. Only nginx's web port is published: `http://localhost:3000` by default.
The API is under `/api` on the same address; SQLite has no server port.

SQLite data uses `${DB_FOLDER:-./db}:/app/db`. The single database contains
separate tables for sets, cards, variants, lists, entries, settings, and other
domains. Backups, authentication keys, cached Pokedex images, scan uploads, and
scan traces keep their configured mounts. Container replacement preserves them.

Set `DB_FOLDER` in `.env` if you want a location other than `./db`, then build:

```bash
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

The root Compose file runs the installed `pokevault:local` image without
reading source files. The optional `build/docker-compose.build.yml` overlay
builds from `build/`; that directory can be removed once the image exists.
Keep Compose, `.env`, `db/`, `data/`, `backups/`, and the Docker image.
See [DEPLOYMENT.md](DEPLOYMENT.md) for lifecycle and recovery details.

## Home-Screen Buttons

### Before Login

| Button | Destination | What a visitor can do |
| --- | --- | --- |
| Collections | `/collection` | Browse official sets, open one, inspect its variants and owned/missing statuses. |
| Binders | `/binders` | Browse only Binders explicitly shared by the administrator. |
| Graded Collection | `/graded` | Browse graded collections explicitly published by the administrator. |
| Card Search | `/search` | Browse official cards, variants, prices, and add cards to the session cart. |
| Shopping cart | `/cart` | Build and share a shopping list. |
| Pokedex, when published | `/pokedex` | Browse the administrator's language collections and preferred cards, read-only. |
| Admin Login | `/login` | Enter the administrator credentials; successful login returns to Home. |

Guest Home shows the combined value of public official Collections, shared
Binders, and published Graded Collections, with their subtotals and visible
owned-card counts. Private Binders,
Decks, and administrator management controls are excluded.

### After Admin Login

| Home button | Destination | What it opens |
| --- | --- | --- |
| Collections | `/collection` | Official set Collections and their independent variant checklists. |
| Binders | `/binders` | Custom Binders containing any selected database printings. |
| Decks | `/decks` | Custom Decks with per-variant required and owned copy counts. |
| Graded Collection | `/graded` | Graded cards and their PriceCharting values. |
| Shopping cart | `/cart` | The administrator's saved shopping list. |
| Card Search | `/search` | Database card search, variant selection, and scanner entry. |
| Custom Entries | `/custom-entries` | Management of user-defined variants/errors and manual prices. |
| Pokedex | `/pokedex` | Species/form browsing and available catalog printings. |
| Analytics | `/analytics` | Existing analysis and portfolio-journal tools. |
| Trades | `/trades` | Existing trade-journal tools. |
| Settings | `/settings` | Admin preferences, scanner setup, synchronization, backups, and account settings. |
| Fetch Logs, header icon | `/fetch-logs` | Recent upstream fetch failures, status filtering, diagnostic IDs, download, and clearing. |
| Logout | `/` | Clears the admin session and returns to guest Home. |

The eye button on the administrator's Home Pokédex tile and Pokédex header
publishes or hides the Pokédex. It defaults to hidden and reuses the settings
table without a schema migration. Guest browsing never allows preference or
ownership edits. The guest Graded Collection button remains visible while
portfolio values load or fail; private collections stay excluded server-side.

Internal pages have a floating Poke Ball Home button. Their top bar offers Logout
for the administrator or Admin Login for a guest. Unknown and removed social
routes return to Home.

## Home Pricing

Home centers the complete owned-card value with Collections, Binders, and Decks
subtotals. The same printing can contribute independently in each list; physical
copies are not deduplicated. Unpriced copies are reported separately.

Guest totals include only public official Collections and explicitly shared
Binders. Private Binders and Decks never contribute to guest quantities, prices,
or list counts. The read-only summary is computed on the server and refreshed
every 30 seconds. The administrator's saved trainer name and the Settings theme
are retained in the polished Home layout. Existing scraper sync is available
from the administrator's header.

## Collections: Official Sets

### Set Browser

`/collection` shows official sets already present in the database. For example,
an official release such as the user's "Delta Reign" example would have its own
Collection if it exists in the catalog; the example name does not create one.

The card-language selector offers only languages saved under Settings > Data &
Sync > Card Download Languages, with English alone by default. Changing the
selector limits set-name and series searches to that language. The
All/Started/Complete filter applies within that language.
Opening a set takes you to `/collection/:setId`. Returning to Collections keeps
the language, search, and progress filter. Set tiles show the current tracking
totals and recorded owned value when available.

### Set Checklist

- Each confirmed variant is a separate card entry with a variant badge. This
  includes detailed finishes, subtypes, stamps, and sizes supplied by TCGdex,
  such as Shadowless, Cosmos Holo, event stamps, and Jumbo printings.
- The administrator edits Owned copies on each variant. The existing required
  count is displayed in the totals and is not editable on official Collections.
- Official entries remain in the checklist; mark them missing rather than
  deleting the official release definition.
- Search by name/number/variant and filter All/Missing/Owned.
- Additional Variants opens the database picker restricted to this set and its
  card language, where explicit Custom variants can be included. Opening a card
  with no cached official variants checks its exact TCGdex detail record.
- Guests see read-only set/variant data without ownership controls. Browsing as
  a guest does not initialize or change a stored list.

Marking a card owned here does not update a Binder or Deck.

## Binders: Custom Collections

Use New Binder to set its name, description, and color. There is only one Binder
type; there is no Planned Binder or physical-copy conversion.

Inside a Binder:

- Add Cards searches the database, not owned inventory.
- Opening a printing displays its available variants, with separate Include
  and Owned controls for each newly selected variant.
- Each selected variant starts as one missing copy unless you explicitly mark
  it owned or choose a different quantity.
- Every included variant displays separately, even when the artwork is shared.
- Owned checkboxes and copy inputs affect only this Binder.
- To record additional copies of an existing variant, edit Copies rather than
  adding a duplicate entry.
- Removing an entry or deleting a Binder does not alter Collections, other
  Binders, Decks, or catalog cards.

## Decks

Decks use the same independent variant checklist as Binders. They do not require
cards from Collection, and there is no Planned/Real Deck split.

Choose a name, description, format, and target size of 20, 40, or 60. Add database
printings and their variants, then enter required and owned quantities. A Deck
can require four copies while only two are marked owned.

The screen reports composition, required copies versus target, owned value,
missing value, and local ownership. The format is a setting, not a guarantee of
rules legality. Physical allocations, conversion, and the old comparison screen
are not part of the new Deck workflow.

## Card Search and Duplicate Indicators

Search the local database by name, number, or ID and filter by card language.
Choose a target Binder/Deck, or open a card's Official Collection. Prices and
ownership never decide whether a database card may be added as missing.

| Indicator on a printing | Meaning | Action |
| --- | --- | --- |
| Plus | No variants are included in the target list. | Choose variants and local ownership. |
| Checkmark | All available variants are already included. | Normal Add is disabled. |
| Minus | Extra variants are available but not yet included. | Add only those extra variants. |

These markers track inclusion, not ownership. A fully included printing can
still have every variant marked missing.

Select multiple printings and use Add Missing Variants to add all their available
variants as one missing copy each. Existing entries are skipped; their ownership
and counts are never reset by repeated addition.

Registering a new Custom variant can change a checkmark to a minus. Open the
printing to create/manage additional variants, or use Custom Entries.

The scanner camera button opens the existing recognition workflow, and Scan Queue
opens persistent jobs. Accepted candidates use the same checklist variant picker.
Confirming already included entries does not create duplicates.

## Custom Entries

Use New Custom Variant, select a database printing, and enter a descriptive name,
such as an error or unusual finish. Official variants are limited to confirmed
source definitions, including TCGdex's detailed variants. A finish absent from
that data can be registered explicitly as Custom; known source-provided promos
are not relabeled Custom.

The manager distinguishes Custom entries from catalog variants, shows where the
definition is used by count, and supports rename, optional manual EUR price, and
deletion when no list uses it. Custom variants are never automatically marked
owned or inserted into existing lists.

Changing a Custom definition's name or price updates its metadata wherever used.
This does not synchronize ownership between lists.

## Fetch-Failure Diagnostics

The administrator can open Fetch Logs with the file icon in the Home header or
the Fetch Logs button in Settings. It opens `/fetch-logs`; guests cannot access
the page, API, or downloads.

- Failures are recorded without enabling verbose debug mode first.
- The view shows newest failures first, with UTC-backed timestamps, source,
  upstream HTTP status, safe endpoint, error type, duration when available, and
  a diagnostic ID. An upstream request ID is included when safely available.
- Filter HTTP 403, 404, 429, server errors, network errors, or all failures, and
  search the displayed endpoint/card IDs and diagnostic IDs.
- Refresh reloads the records. Download saves retained sanitized JSONL records.
  Clear removes the dedicated fetch log after confirmation.
- Card/set/series requests, direct scanner catalog lookups, normal artwork, and
  scan-candidate artwork use the logging helpers. Timeouts and invalid JSON or
  HTML responses are recorded too; image failures are logged even if a card-back
  placeholder is returned to the browser.
- Dedicated records exclude authorization headers, keys, response bodies, URL
  credentials, query strings, and fragments. Non-TCGdex image URL paths are
  hidden as well.
- Default storage rotates three files of up to 1 MiB each under
  `./data/fetch-logs`. The UI shows recent in-memory records if the log file
  cannot be opened, with a persistence warning.

An upstream 403 is not silently presented as a missing variant. Card-fetch HTTP
failures report the upstream status and diagnostic ID in a 502 response. Logging
does not bypass remote access restrictions or guarantee an upstream fetch will
succeed. HTTP 200 entries can indicate invalid JSON, HTML, or invalid image data.

## Other Admin Areas

| Area | Available tools |
| --- | --- |
| Pokedex | Browse species/forms and their printings. Card details use the checklist picker. |
| Analytics / Products / Dashboard | Existing analysis and product/inventory-journal tools. Their legacy accounting is separate from checklist Home pricing. |
| Trades | Journal exchanges and their existing inventory accounting. This does not automatically mark independent checklists owned. |
| Settings: General | Avatar/name, theme, currency, photo preferences, Home contacts and source links. |
| Settings: AI Scanner | Scanner provider/model/key, connection testing, fallback, and optional image diagnostics. |
| Settings: Data & Sync | Catalogue sharing/import, synchronization, card languages, backups, restore, CSV and cache maintenance. |
| Settings: Card images | Reverse holo downloads, review decisions, uploads and image history with undo. |
| Settings: Notifications | Telegram and alert preferences. |
| Settings: Account | Administrator password change. |

There is no website language selector; catalog card languages remain selectable.
See [Settings data workflows](SETTINGS_DATA.md) for catalogue sharing without
personal records, recovery behavior, image undo, diagnostics and public contacts.

## Source References and Verification

- [Active application routes](../frontend/src/App.jsx)
- [Home and pricing](../frontend/src/components/checklists/ChecklistHome.jsx)
- [Official set browser](../frontend/src/components/checklists/CollectionsOverview.jsx)
- [Shared checklist screen](../frontend/src/components/checklists/ChecklistPage.jsx)
- [Binder, Deck, and Custom Entry management](../frontend/src/components/checklists/ChecklistManager.jsx)
- [Database card picker](../frontend/src/components/checklists/CataloguePicker.jsx)
- [Variant/ownership picker](../frontend/src/components/checklists/VariantPicker.jsx)
- [Checklist API](../backend/api/checklists.py)
- [Checklist domain and pricing](../backend/services/checklists.py)
- [Storage models](../backend/models.py)
- [Fetch failure recorder](../backend/services/fetch_diagnostics.py)
- [Admin Fetch Logs screen](../frontend/src/pages/FetchLogs.jsx)
- [Backend regression tests](../backend/tests/test_checklists.py)
- [Browser regression tests](../frontend/tests/visual/checklists.spec.js)
- [Single-container integration check](../scripts/test-container.sh)

This is a source-based guide, not a report of a running deployment. Full runtime
verification requires the application's Python/Node dependencies and a Docker
host; editor diagnostics and source checks do not replace those tests.

# Collections, Binders, and Decks

## Fresh-App Scope

This checklist model targets a new application database. No migration of old
inventory, physical allocations, Planned Binders, or Real Decks is implemented.
Do not point this revision at an existing installation expecting automatic data
conversion. Migration work must be explicitly requested before reusing old data.
Do not delete an existing database or volume as an upgrade procedure.

## Deployment Layout and Disposable Source

The [runtime Compose file](../../docker-compose.yml), `.env`, `db/`, `data/`, and
`backups/` stay in the deployment directory. All source, documentation, tests,
and Docker build files live in `build/`. Existing database and filesystem mounts
keep the same paths; moving source requires no schema or data migration.

From the deployment directory, build and start an update with:

```sh
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

After that build succeeds, `build/` can be removed. Ordinary
`docker compose up -d` and container recreation use the installed
`pokevault:local` image. Keep that Docker image, or export it with
`docker image save -o data/pokevault-image.tar pokevault:local` before
moving hosts. Load it with `docker image load -i data/pokevault-image.tar`
on the destination. Compose, `.env`, and persistent data do not replace a missing
application image. See [deployment and recovery](DEPLOYMENT.md#running-without-source-files).

## List Types

For temporary shopping lists and shareable QR codes, see the
[Shopping cart guide](SHOPPING_CART.md). Cart selections do not change ownership.

| Type | Meaning | Where it opens |
| --- | --- | --- |
| Collection | An official release/set, with its catalog cards and confirmed variants. | `/collection` and `/collection/:setId` |
| Binder | A custom collection of cards from any supported database sets/languages. | `/binders` and `/binders/:binderId` |
| Deck | A custom list with required/owned copy counts, target size, and format. | `/decks` and `/decks/:deckId` |
| Graded Collection | Owned slabs with company, grade, certificate, and graded/RAW values. | `/graded` and `/graded/:listId` |

Card valuations use TCGCollector RAW prices. Graded groups use PriceCharting for
their saved companies and grades and are private until explicitly published. See
[Pricing and graded cards](PRICING_AND_GRADED.md) for source matching,
general-grade estimates, currency conversion, and database compatibility.

There is one Binder type and one Deck type. Neither requires inventory from
Collection. There are no physical/planned conversions or shared-copy reservations
in the active checklist workflow.

Ownership is local to each list. Marking a variant owned in one Binder does not
mark it owned in another Binder, a Deck, or its official Collection. Editing or
deleting an entry changes only that entry. Deleting a list does not change other
lists or the card catalog.

## Trade Binders and availability

When creating or editing a Binder, the administrator can enable **Trade Binder**
(off by default). A yellow Trade Binder badge identifies it in the gallery and
on its detail page. This designation uses existing user settings; it requires
no schema migration or reset and preserves current entries and ownership.

Trade Binders always appear before ordinary binders in the gallery, including
filtered search results. The selected sort applies separately to each group:
A-Z sorts the Trade Binders A-Z first, then ordinary binders A-Z; descending,
date, progress and value sorting also keep Trade Binders at the top. Guest lists
apply the same order to published binders. Visibility eyes use red for hidden
and green for published, independently of the selected accent theme.

The **!** availability hint uses the following quantities for the exact catalogue
printing, language, and variant:

- Trade Binder: all owned copies, even when only one is owned.
- Official Collection: copies above one (`owned - 1`).
- Ordinary Binder: copies above its required target (`owned - required`).
- Decks and Graded Collections do not supply available copies.

Zero or negative surplus produces no hint. For example, owning five copies makes
five available in a Trade Binder, four in a Collection, or three in an ordinary
Binder with a two-copy target. The hint
in Collections, Decks, ordinary Binders, and Card Search opens a tooltip on hover,
keyboard focus, or tap, showing the source list type/name, finish, and available quantity.
It is suppressed in Trade Binders themselves, on hidden Collection entries,
and for a destination variant that already owns at least one copy, even if it
still needs more. Guests see sources only from published Binders (including Trade
Binders) and visible official Collections; private Binder names and counts stay private.

Binders allow 0-99 owned copies independently of their 1-99 required target.
Extra owned copies contribute to inventory and value while completion is capped
at the target. Lowering the target preserves ownership. To keep the existing
database constraint compatible, surplus binder rows store a capacity large enough
for ownership and save the actual target in existing user settings. API responses,
progress, and exports use the actual target; backups retain it without a migration.

These hints are informational. They do not reserve copies, move cards, change
completion, or mark another list owned. Multiple lists can need the same copy;
the administrator must update ownership when moving it.

## Collection enrollment

Opening an official Collection creates any missing checklist entries from the
card and variant definitions already downloaded into the catalogue. Entries are
inserted together in a database batch instead of individually. Reopening a set
whose known variants already have entries skips that enrollment work, regardless
of how many cards are owned: a 0%-collected set can be fully enrolled. Existing
entries and ownership are kept. New catalogue cards or variants can still add
missing entries on a later opening. This optimization does not disable scheduled
catalogue discovery, metadata enrichment, image downloads, or price refreshes.

## Attack and Ability data

Catalogue sync stores each Collector card's attacks (energy cost, optional damage and effect
text) and Abilities (type, name and effect text) alongside its other metadata, for every
sync and every language in **Settings -> Data & Sync**. An attack with no damage remains an attack,
not an Ability; when a card page lists neither, nothing is invented. Pokemon cards that still have no
attacks or Abilities are treated as incomplete metadata and are filled by the normal paced
metadata enrichment (the existing per-sync request limit and 7-day retry cooldown). Cards whose
last attempt predates this parser are retried once without waiting for that cooldown. Nothing is
bulk-rewritten and no schema change or migration is needed.

## World Championships deck collections

TCG Collector's older **WC Deck** lists reuse card IDs from the original expansion.
A shared card keeps that original expansion: Sableye #48 is Stormfront, and its
Normal/Reverse Holo variants belong in Stormfront. Its **WC Deck 2009 (Crowned
Tiger: Tsubasa Nakamura)** variant belongs only in that championship collection;
its Happy Luck variant belongs only in the 2010 Happy Luck collection. Official
collections, enrollment, variant selection, and set-filtered public/admin search
apply this rule. Custom Binders and Decks can still include any confirmed variant.

Some newer WC releases have distinct, native card IDs with their own Normal or
Gold Signature variants. Those stay in their WC collection. The Japanese World
Championships Yokohama expansion also remains a distinct expansion. Cards without
an expansion symbol, such as basic Energy, use the exact expansion published in
the card title; an unverified shared-card expansion is never guessed from a WC list.

An offline audit shipped with this update covers all 80 English WC deck lists
verified on November 26, 2026. On first startup after updating, the app repairs
legacy WC assignments before starting scheduled jobs. It creates a SQLite safety
backup in the mounted backup directory first, then applies the correction as one
transaction. Incorrectly enrolled owned variants move to the proper official
collection; duplicate target rows merge while preserving the total owned copies.
Unowned incorrect entries are removed and the right collection enrolls its valid
variants when opened. Custom entries, custom Binders/Decks, card/variant IDs,
uploaded images, and Pokédex preferences are preserved. The repair records its
successful revision and skips subsequent starts. No schema migration, full sync,
or source request is needed. A failed backup or unsafe merge rolls back the repair.

After installing the updated image, an optional inspection command is:

```sh
docker compose exec app python -m scripts.repair_wc_collections
```

This defaults to a dry run (or reports `already_applied` after the startup repair).
`--apply` requests the same backed-up repair explicitly. An offline local database
can be selected with `--database`; `--backup-dir` selects a backup destination.

## Collection Progress

Every Binder, Deck, and official Collection tile and detail page shows a
**Collected** percentage bar. Binders and Decks count owned copies divided by
required copies; partial ownership contributes proportionally (1 of 3 is
33.3%). Official Collections need one copy of each variant, so extra owned
copies increase inventory and value without inflating completion or covering a
missing variant. Deck target size remains a separate deck-building count. Empty
lists and unstarted Collections show 0%; only fully collected lists show 100%.

The detail bar always describes the whole list, including while Owned/Missing
or card-search filters are active. It updates after ownership edits and is
visible to guests only for lists they can already access. Progress uses existing
quantities and requires no schema changes or extra stored counters. Home shows
two counters: Unique cards owned and Total cards owned. Unique counts each
printing/language/variant once across visible lists, including the same finish
in graded groups; Normal and Reverse Holo count separately. Total still counts
all owned copies. The tracked/visible-list
counter is no longer displayed.

## Login and navigation

Login starts with empty username and password fields; the app does not prefill
the administrator or a previously used username. The account button is labelled
**Login**. Administrators have a Settings gear beside Logout in the header on
Home and other pages. Guests do not see Settings, and a direct Settings URL
redirects to Login.

The Analytics page is temporarily disabled and removed from navigation. Its
source and stored data are retained, and old Analytics URLs redirect to Home
after authentication. Other list and portfolio views continue to work.

The live Trades P/L panel compares the selected give/receive card and cash
values, rather than rating the draft out of 100. Empty drafts show no calculated
profit. A complete comparison shows the value difference and the percentage
relative to the give value. Missing card values leave P/L unknown; a zero give
value has no percentage denominator. The former empty score of 12 was a fixed
display placeholder, not a result calculated from saved trades.

## Guest Binder Visibility

**Card Search** is also available without logging in. Guests can browse official
cards in enabled languages, select variants, view metadata and price history,
enlarge images, and add cards to their session cart. Catalogue editing, scanner
controls, and private custom cards remain restricted to the administrator.

Visitors can open **Binders** from Home without logging in. Only Binders marked
**Visible to guests** appear, and visitors can view their cards, quantities, and
values without editing them. Hidden Binder links return a not-found response.
Decks and all list editing still require administrator login.

On the administrator's Binders page, the eye button switches each Binder between
**Hidden from guests** and **Visible to guests**. New Binders start hidden. The
choice persists across restarts and takes effect on subsequent guest requests.
Open guest pages refresh every 30 seconds.

This change reuses the existing `binders.is_public` column, whose default is
false. It requires no schema migration, database recreation, or data import;
existing lists, cards, quantities, and visibility choices are preserved. When
updating an installation that already uses this SQLite checklist schema, keep
the existing database directory, environment file, and persistent mounts, then
rebuild the app with `docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build`. A backup from Settings is
recommended before replacing application files. The fresh-app scope above
still applies to databases from older inventory-based revisions.

## Searching saved lists

Binders, Decks, and Graded Collection offer a search field above the list tiles.
It matches the list name/description, or cards inside it by name, set name/code,
number, or language. Binders and Decks also match exact saved variant names.
Case and accents are ignored, and multiple words narrow the match; a query such
as `Kanto Pikachu reverse` can combine the binder name with a card and finish.
Missing and partially owned entries are included. Empty lists remain searchable
by their own names and descriptions.

Search is applied on the server before list values are calculated. Guest searches
remain restricted to published lists owned by the administrator. The `q` URL
parameter preserves the search across reloads and returning from a list; sorting
and the clear-search button keep the other URL choices intact. No schema change
or card import is required.

## Floating page navigation

After scrolling down, theme-aware Back and Back to top buttons appear at the
bottom right. Back follows the in-app history, including Pokédex detail chains;
a directly opened detail link falls back to its parent list. Back to top honors
reduced-motion settings and moves keyboard focus to the page heading. The page
reserves space below its contents so these controls do not cover the last row.

## Share Links, Filters, and Ownership Colors

Each Binder or official Collection has a **Share link** button on its detail
page. Select All variants, Owned, or Missing, optionally search cards, then copy
the link. It uses the current site's origin, so a deployment opened at its HTTPS
domain automatically produces links for that domain without another setting.
The same dialog automatically generates a QR code for that exact link. Scan it
on another device or choose **Download QR code (PNG)** to save a high-resolution image
for printing or sharing. The code preserves the ownership filter, card search,
language, and sorting. QR images are generated locally in the browser without
an external QR service; no login token is encoded and no database changes are
needed. A QR code keeps the same visibility rules as the copied link.

- `/binders/12?status=owned` opens that Binder's owned cards.
- `/collection/SET_ID?status=missing` opens that Collection's missing cards.
- `card_q` preserves the card name/number/variant search; `lang` is retained when
  present. `card_q` is distinct from the parent Collections page's set search.
- Filters survive reloads and browser Back/Forward. Choosing Collection removes
  the ownership parameter in official Collections; choosing All does so in
  Binders and Decks. Unrecognized status values use that view's default.
- Official Collections default to **Collection**, the first option, showing all
  non-hidden cards and variants. **All variants** includes hidden cards and uses
  `status=all` so shared links and QR codes preserve that explicit choice.

**Owned** means at least one copy is owned. **Missing** means fewer copies are
owned than required. A Binder or Deck's 1-of-3 entry therefore appears in both
filters, with one owned copy and two missing copies. In official Collections,
one or more copies make that variant collected; zero makes it missing.
Filter labels count matching variants, and
the detail shows owned/missing copy counts for the displayed entries. The full
list header continues to report the full list's ownership and value.

Official Collection detail pages also show a **Trade: N** tag whenever more
than one copy of the same card variant is owned. N is owned copies minus one:
two owned copies show **Trade: 1**, five show **Trade: 4**. Choose **For Trade** in the
ownership dropdown to show only those variants, with the current search and
sorting. One Normal and one Reverse Holo do not count as duplicates. Tags and
filter counts update after ownership edits and are visible to guests; shared
links and QR codes retain the filter as `status=for_trade`. This uses existing
owned quantities without database changes and does not apply to Binders, Decks,
Graded Collections, or other card views.

Collection **Owned copies** controls and the additional-variant picker accept
0-99 copies. Reducing two copies to one removes the trade tag while keeping that
variant collected. All owned copies count toward the collection's value and
Home's total-card counter. Existing database constraints are preserved: the
internal storage target adjusts with the owned quantity, while API responses
expose one required copy per collection variant and a separate collected count.
No schema migration, reset, or reimport is needed.

Checklist quantity edits appear immediately. Rapid changes are combined and
saved after 1.5 seconds without another change to that entry, including edits
to both Copies and Owned. Buttons stay usable while saves run; a status line
offers Save now and Retry save. Leaving the list flushes pending saves, and
closing the tab while unsaved edits remain prompts to prevent losing them.
Confirmed writes refresh dependent totals in the background.

### Export collection cards

Inside an official Collection, **Export cards** downloads CSV or JSON with one
record per exact card variant. Choose **Current view**, **Collection**, **Missing**,
**Owned**, **For Trade**, **Hidden cards**, or **All variants**. Current view follows
search, ownership/price/number filters and sorting; other scopes use the whole
collection in the chosen sort order. Hidden variants are excluded except in
Hidden cards, All variants, or a current view that includes them. An empty scope
disables the download until a matching scope is selected.

Files include card/set identity, number, language, release date, variant, rarity,
category, types, HP, artist, owned/required/missing/trade quantities and available
unit prices in the selected currency and EUR, with price-source/fallback labels.
Unknown prices remain empty in CSV or null in JSON. No images, uploaded photos,
image URLs, artwork metadata or availability hints are exported. CSV supports
UTF-8 text, quoted commas/newlines and protection against spreadsheet formulas;
JSON keeps literal text and includes the collection, scope and export timestamp.

The button is available to admin and guests in Collections only, and is absent
from Binders, Decks and Graded Collections. Pending quantity changes are saved
before opening the export window. Generating the file uses already loaded card
data and does not change ownership, visibility or the current filters. No database
migration or additional scraping is involved.

### Hidden collection cards

On each set tile in the **Collections overview**, **Full set value** estimates one copy of every
non-hidden variant, regardless of how many copies are owned or currently missing.
It uses the selected currency, EUR companion, price-source preference, manual
prices and language-fallback setting. Unknown prices are excluded with an
unpriced-variant count; if none have a price, the badge shows a dash. Hiding every
variant gives a zero value. Hide/restore actions, including bulk actions, refresh
the estimate. Search and ownership filters do not change this full-set estimate.
It is not shown in the individual card-list header. Values load separately for
tiles near the viewport, with at most two requests running together, and pause
automatic refreshes outside the viewport. The read-only value endpoint returns
only totals, using cached prices and the current hidden-card settings; it does
not enroll collections, return card/image payloads or scrape prices. The main
gallery retains its fast counts/owned-value query. No schema changes are needed.

In an official Collection, open a card's details by clicking its name, then use
**Hide card** beside the chosen variant. That variant stays saved but disappears
from Collection, Owned, Missing, and For Trade. All variants includes it with a
**Hidden** tag. Choose **Hidden cards** in the
ownership filter, open its details, and select **Restore card** to show it again.
Hiding one finish does not hide the other variants or the same card in another
collection, binder, or deck. Binders, Decks, Graded Collections, and Card Search
do not offer this action.

Hidden variants count toward neither collected progress nor the required total,
and their missing-copy value is excluded. Saved owned copies still count toward
inventory and portfolio value. Ownership, prices, images, and custom variants
are retained. Normal proxy scopes omit hidden variants; the explicit current-view
scope can print the Hidden cards view. Shared links and QR codes retain
`status=hidden`; guests can browse that view but only the administrator can hide
or restore cards.

Visibility choices use existing per-user settings, scoped to the collection and
variant. They survive restarts, normal syncs, and database backups without a
schema change. No cards or collection entries are deleted by Hide card.

Each variant has a matching border and subtle glow: **green** when all required
copies are owned, **red** when none are owned, and **orange** for partial ownership.
The state is derived from that list's quantities, updates after edits, and stays
consistent across themes. Text labels and quantities accompany the colors.

Sharing does not change visibility or grant edit access. Hidden Binders remain
hidden, and the share dialog explains how their existing eye toggle controls
guest access. Guests see shared Binders/Collections read-only. Decks remain
private and do not show the Share link button. If clipboard access is unavailable,
the link stays selectable for manual copying. No database/schema change is needed.

## Variant Identity

A checklist entry identifies one database printing and one variant, such as
Normal, Reverse Holo, or Holo. Language is part of the printing identity, so a
Japanese card is not silently treated as its English counterpart.

TCG Collector sometimes reuses the original card ID in Prize Packs, holiday
calendars, and other reprint lists. Imports keep the expansion identified on the
card tile, while the saved per-set sync manifest records each additional set
membership. Collection detail, public views, and the card picker include those
memberships; ownership remains independent in each collection. Importing a
Prize Pack must not move Journey Together cards out of their original set.

For existing affected databases, rebuild the app and run this targeted repair
inside the container. It verifies the source lists and creates a complete SQLite
backup before changing only incorrect expansion assignments:

```sh
docker compose exec app python /app/scripts/repair_collector_set_membership.py --set tcgc11645 --set tcgc11680 --apply
```

Omit `--apply` for a dry run. The command uses the configured application
database, including the legacy filename fallback; `--database` can select a
specific SQLite file. The example checks Journey Together and Ascended Heroes.
Card IDs, variants, ownership, uploads, prices, and schema stay intact. No reset
or personal-database replacement is needed.

- Official choices use the TCG Collector printing IDs and names in `variants_detailed`, not a four-finish enum.
- Each detailed definition preserves its type, subtype, foil pattern, stamps,
  size, provider variant ID, and marketplace IDs. Examples include Shadowless,
  Cosmos Holo, set-logo stamps, event stamps, and Jumbo printings when the source
  actually lists them. A campaign such as Burger King is not inferred merely
  from a matching artwork or finish.
- Older responses fall back to their confirmed boolean flags, including extra
  flags such as `wPromo`; the flags are no longer limited to four imported keys.
- Unknown variants are not replaced with an invented Normal variant.
- Sibling-language fallback flags do not confirm a variant for a different
  localized printing; native confirmation is required.
- Confirmed official variants are frozen once known; later syncs can update
  prices and metadata without expanding that official definition.
- Finishes/errors absent from the source can be created explicitly as Custom
  variants. Source-provided special variants remain official, not Custom.
- Every included variant appears as a separate card with its variant badge.
- Custom variants also display a Custom badge.

Provider variant IDs are scoped to a card printing, not treated as globally
unique card IDs. Stable internal keys keep two stamped/foil versions separate
even when they share artwork. Names alone do not collapse detailed variants.

The initial official snapshot stays frozen; ordinary syncs refresh pricing and
marketplace mappings for its existing definitions rather than silently rebuilding
it. This fresh-schema revision does not convert an older four-flag snapshot or
an existing database automatically.

## Compact Card Grids and Image Preview

Collections, Binders, and Decks use shorter thumbnails and a denser responsive
grid so more variants fit on screen. Variant and Custom badges sit below each
image in a larger, readable size, including wrapping for long variant names.

Click or keyboard-activate a card image to open its large artwork in the site's
image viewer. Close with **X**, **Escape**, or by clicking outside the picture.
The viewer supports zooming and panning and restores focus to the image button
when closed. Guests can preview cards on the lists they can already access.
An uploaded variant correction stays selected in the enlarged preview, including
its revision, rather than reverting to the default card artwork.

## Printable Proxies

Open a Collection, Binder, or Deck and choose **Generate proxies**. The generator
uses the saved checklist, with no JSON preparation or re-import required.

- **Minimal placeholder** preserves the supplied proxy templates' Poké Ball
  artwork, card name, set name, card number, variant, language, and cutting lines.
  Known printed set totals give numbers such as `#083/094`; promo numbers stay intact.
- **Full card image** uses large artwork from the same image service as the card
  viewer, including uploaded default and variant corrections. It retains a small
  variant/language/number footer and PROXY label. Missing or failed images use the
  minimal template; the completion message reports how many proxies used it.
- Choose **Missing**, **All**, **Owned**, or **Current filtered view**. The current
  card sort order is preserved. Missing includes partially owned variants and
  prints only the remaining copies by default: 1 owned out of 3 prints 2 proxies.
  Owned uses owned quantities; All and Current view use required quantities.
  **One per card variant** prints each selected variant once instead.
- Preview every selected proxy in its PDF page order. Use the page dropdown or
  previous/next buttons to browse all pages; click any preview to enlarge it.
  Copies are repeated exactly as they will print. A4 and US Letter both
  fit nine cards per page. The original template size is **65 × 90 mm**; optionally
  choose **63 × 88 mm**. Print at **100% / actual size**, with scaling disabled,
  and cut along the dashed borders. PDFs are limited to 2,000 proxies per download;
  narrow the filtered view for larger lists. Closing the dialog cancels generation.

Guests can generate proxies for checklists they can already view. Private
Binders and Decks retain their existing access rules. The generator changes no
ownership, quantities, images, or database schema. It runs in the browser with
a bundled PDF library and placeholder, without a third-party PDF service or CDN.
Normal image requests may populate the existing image cache. Existing full
database backups continue to carry the corrected artwork used in future exports.

The Pokédex also offers **Generate proxies**, with a required dropdown for a
single generation. It uses the selected card language, completion mode, and
form-family filter, independently of the overview's ownership/search filters.
Choose **Missing Pokémon**, **Owned Pokémon**, or **All cards** to print one proxy
per matching entry. All includes both ownership states within that generation;
there is no export-all-generations option. Choose **Pokémon artwork (placeholder)**
or **Preferred card image**. An unavailable or unset preferred card uses the
entry's Pokémon artwork; the generator never selects an arbitrary printing.
The Poké Ball template remains the last fallback if artwork is also unavailable.

## Card Information and Artwork Zoom

Card dialogs include the saved set name/series/code, release date, card number,
language, rarity, category, HP, artist, evolution/stage, regulation mark, retreat
cost, Pokémon mappings, attacks, abilities, weaknesses, resistances, card effects,
and latest successful price check where available. Shared currency conversion
and price fallback rules still apply, including the individual variant prices.
Unknown metadata is not invented and card dialogs do not force a full re-sync.

In Collection, Binder, and Deck details, administrators can click a card name to
open these details. Pokédex printings offer a **Card details** button alongside
their separate preferred-card control. Click the main or variant image inside a
card dialog to enlarge it, including corrected artwork for that exact variant.
Close with X, Escape, or outside the picture; the underlying dialog stays open.

## Corrected Card and Variant Images

Administrators can choose **Replace image** on any card variant in a Collection,
Binder, or Deck. The card's variant picker also offers **Replace default image**
for the printing and **Replace image** for each variant, including Custom
variants. Choose a JPEG, PNG, or WebP file (up to 12 MiB), review the preview, and
save it. The editor uses the site's existing modal, buttons, and mobile sheet.

A variant correction applies to that exact printing and variant in every list.
Other variants and languages keep their own images. A default correction applies
to the language-specific card and supplies artwork for variants without their
own correction. Variant images take priority over the default, which takes
priority over upstream catalogue artwork. **Use default image** removes a
variant correction; **Use catalogue image** removes the printing's default
correction. Neither action changes quantities or ownership. Guests see the
corrected artwork on pages they can already access and cannot upload or reset it.

Uploads are normalized to JPEG, oriented correctly, stripped of metadata, and
scaled to a maximum edge of 1400 pixels. Their bytes and revision timestamps
are stored in the existing `image_cache` table under a dedicated `uploaded-art:`
namespace, keyed by the language-specific card ID and stable variant ID. This
requires no columns, tables, or SQLite schema-version changes. Renaming a Custom
variant preserves its correction; deleting it removes that variant's upload.
Normal catalogue/pricing syncs keep these uploads, even if upstream image URLs
change. Revisioned relative image URLs refresh the artwork after replacement
and work on another host without storing the old server address.

For deployment migration, download a **full SQLite database backup** from
Settings, restore that backup on the destination, and restart the backend to
apply the staged restore. Full backups include these image bytes together with
card and variant identities, so no separate image directory needs to be copied
for corrected artwork. Updating application files can keep using the existing
SQLite database unchanged. CSV/card-list exports do not contain image bytes and
are not substitutes for a full database backup.

## Adding Cards and Duplicate Handling

On phones, Collection, Binder, and Deck detail pages place the name/cover,
progress and prices above a separate action grid. Buttons cannot squeeze the
summary into a narrow column. Pokédex preferred-card details also stack below
their preview on phones, keeping names and prices readable.

Image previews contain wheel, pinch and drag gestures without scrolling the
page behind them. Closing a preview restores focus without moving the list.
Nested dialogs share a page scroll lock until the final dialog closes; their
own content can still scroll. Native non-passive gesture handlers prevent
React's passive-listener warnings while preserving pinch/pan controls.

The phone layout and gesture regressions are covered by
[mobile-layout.spec.js](../frontend/tests/visual/mobile-layout.spec.js), including
320, 390 and 430 px detail headers and an audit of the other main pages. Run
`npm run test:visual:mobile-webkit` from `frontend/` for the WebKit phone cases
after installing Playwright's WebKit browser.

Card prices are emphasized in green on Binder, Deck, Collection, and Card Search
tiles, including list totals and variant selection. Alternate currencies still
include EUR, and hovering/focusing/tapping a price still shows conversion details.
Tiles use equal heights within each grid and the same compact artwork size.
Long variant labels end with an ellipsis; hover to read the full name. Search
tiles summarize multiple finishes on one line, with every finish in the hover title.

In Settings, the Price Type selector is hidden; saved pricing preferences remain
unchanged. **Delete my card photos** requires two separate warnings and a final
**Permanently delete all my card photos** action. Cancelling either warning keeps
all photos. This action concerns private collection-card photos; catalogue
artwork, corrected variant images, and scanner diagnostics keep their own controls.
The former About panel is replaced with **Source & data**, linking TCGCollector
and the original project while identifying the app as a custom fork.

For a single card, select Include and set Owned copies. New entries default to
one required copy and zero owned copies. Binders and Decks also let you edit the
required count and use an ownership button to mark all required copies owned.

Bulk selection is offered only for printings with variants available to add. It
adds each available variant as one missing copy, skipping already included
variants without changing their quantities or ownership. This includes explicitly
registered Custom variants; creating one does not add it to existing lists.

| Inclusion indicator | Meaning | Normal Add behavior |
| --- | --- | --- |
| Plus | No variants of this printing are included. | Opens variant selection. |
| Checkmark | All available variants are already included. | Disabled to prevent duplicates. |
| Minus | Some variants are included and additional variants are available. | Offers only the additional variants. |

Inclusion is not ownership. A card can have a checkmark because every variant is
present in the Binder as missing. Registering a new Custom variant changes that
printing's indicator from checkmark to minus until the extra variant is included.

To require another copy of an existing variant in a Binder or Deck, edit Copies.
Do not create another identical entry. The database enforces one entry per list/variant.
Required copies are 1-99. Binders allow 0-99 owned copies, including copies above
the target. Decks cap owned copies at the required target.

Quantity controls share the site's dark surfaces, rounded borders, and red focus
accents: **minus | editable number | plus**. Type a number and press Enter or
leave the field to save, or use the side buttons to change it one copy at a time.
The buttons stop at the allowed limits. Tapping plus/minus does not focus the
number editor or open a phone keyboard. When typing, the keyboard action is
**Done**; Enter confirms the value, closes editing, and keeps focus at that
quantity control without advancing to the next card or variant.
Empty or invalid values restore the
previous quantity. Deck required copies cannot fall below the copies already owned;
Binder targets can be lowered without discarding owned copies.
The same controls appear in Collections, Binders, Decks, and the variant picker.

Include and Select visible use styled checkboxes with keyboard focus indicators.
Ownership uses a themed toggle button: red for missing, orange with a copy count
for partial ownership, and green for fully owned. Clicking it marks all required
copies owned, or clears ownership when already fully owned. The button also
appears in variant selection and on a preferred Pokédex card, keeping ownership
separate by language. Space and Enter activate it; its pressed state announces
partial ownership. Guests continue to see quantities without editing controls.

## Image and pricing settings

**Settings → Card images** contains **Reverse holo images & review**, including
automatic downloads, manual uploads, and review controls. **Settings → Pricing**
contains **PriceCharting pricing**, set matching, and price-match reviews. These
panels have dedicated tabs so they do not expand **Data & Sync**; sync jobs,
update intervals, and backup controls remain in **Data & Sync**.

**Image collection scope → All collections** processes all enabled collections
in one resumable image job. Each set keeps its own source URL and automatic
cutoff. A single collection can still be selected for a targeted download or to
edit its source URL. Uploaded images and dismissed review entries stay protected.

The reverse holo search cutoff is automatic: it uses the set's printed size,
retained from card-detail metadata, with confirmed normal/reverse pairs as a
fallback for older catalogue records. Cards beyond the cutoff and secret/full-art
cards are excluded before variant matching or image downloading. No manual
card-count field is needed. Old saved manual counts do not override set data.

## Binder, Deck and Graded Collection images

Administrators can choose **Set image** on a list's tile, in its Edit dialog,
or on the detail page. Upload a JPEG, PNG, or WebP (up to 12 MiB), check the
preview, then select **Save image**. **Change image** replaces it and **Remove
image** asks for confirmation. The image appears on the overview tile and beside
the collection name on its detail page. New lists can receive an image after
their first save. Removing an image leaves the cards and ownership unchanged.

Private list images require authentication. Guests can view the image of a Binder
or Graded Collection that the administrator has published; they cannot change it.
Deck images remain private. The server validates and resizes uploads
and strips image metadata. Uploads use a separate namespace in the existing
binary image table, survive sync, and are included in full SQLite backups and
restores. Existing databases need no schema change. Deleting a list also removes
its uploaded image. Official set Collection artwork continues to come from the
set database.

## Official Collections

Collections are browsed by official set, such as the user's example of a
"Delta Reign" collection. The set must exist in the local catalog; names in
examples do not create or certify an official release.

Collections show each set's release date and offer Newest first or Oldest first;
sets without a release date appear last in either direction. Inside an official Collection, cards
are ordered naturally by their printed number: `001`, `002`, ... `010`, ...
the highest number. Padded and unpadded numbers sort together, variants of the
same printing stay together, and alphanumeric numbers such as `74a` and `TG10`
retain their printed identity. This order applies to administrators and guests,
including Collections created before this update.

Card Search and Add Cards offer release-date and card-number sorting. Newest
first orders set release dates descending, then higher card numbers first within
each set (for example `201`, `010`, `002`). Oldest first reverses both. Sorting
happens before pagination so later pages cannot hide newer matching releases.
Undated sets and missing card numbers stay last. Explicit card-number sorting
remains available; the official Collection checklist itself stays `001` upward.
These changes affect display order only and require no database migration.

The Binder overview defaults to name A–Z, with Z–A second in the dropdown.
Deck overviews default to newest-created first. Both offer oldest-created,
name A–Z/Z–A, most/least collected, and highest/lowest owned value. Creation dates
come from the existing list records; undated lists appear last. Progress sorting
includes partially owned quantities. The selected overview order is stored in `sort`.

Inside Binders and Decks, cards default to newest release, with oldest release,
card number in either direction, and name A–Z/Z–A also available. Release sorting
uses the card's own language-specific set date and higher card numbers first
within that set. Unknown dates/numbers stay last. The selected `card_sort` survives
reloads and is included in shared Binder/Collection links alongside ownership
and search filters. Official Collections still default to ascending card number.

The retained Analytics source limits newly detected set names to three with an
`… X more` expansion, but the Analytics page is currently disabled.

The Card Search and Add Cards language dropdowns use the card download languages
enabled in Settings. English alone offers only English; English and Japanese
offer exactly those two languages. Searches wait for the configured languages
to load and fall back to an enabled language if the previous choice is no longer
available. A picker opened inside an official Collection stays locked to that
Collection's language.

Settings offers TCG Collector's five real regions: English / International,
Japanese / Japan, Korean / Korea, Chinese Simplified / China, and Indonesian /
Indonesia. Only selected languages are fetched and offered in Card Search;
English remains the default. Their existing composite IDs and language-scoped
collection/Pokédex progress keep each regional catalogue separate. No schema
change or database reset is needed.

Card Search includes the same collection navigation tabs as Binders and the
other checklist screens. Guests see public destinations; Decks and Custom
Entries require the administrator. Search and Add Cards measure their available
content width, including inside a dialog, before choosing two to seven columns.
Very narrow or zoomed layouts use one column. Each normal page contains six
complete rows (6–42 cards); only the final page may have fewer cards. Resizing
resets pagination when the column count changes. Images are capped at
144 px on phones and 160 px from the small breakpoint.

Narrow picker tiles give the price and its EUR companion a full row below the
card identity. Long variant tags remain truncated with their full names on hover.
Add Cards has a stable dialog height while searching, including loading and
empty results. Search waits briefly for typing to pause, cancels superseded
requests, and keeps the previous results visible while updating within the same
language and list. Selection is disabled until the new results arrive.
**Select visible** is a themed button; pressing it again clears that page's
selection. Partial selection is indicated and supports the keyboard.

Recently loaded catalogue results are reused for one minute. Original card
scans can also remain in the browser cache for one minute, reducing repeat
requests when switching languages. First-time scans still need downloading;
custom images remain uncached and uploaded corrections retain revision URLs.

Preferred Pokédex tiles use the same responsive card summary as other grids.
Pokémon names can wrap, card identity and prices have their full tile width on
narrow layouts, and each currency amount stays together.

Card actions use 44 px touch targets and fixed-size icons, stacking when the card
cannot fit both buttons. Binder/Deck bulk selection remains beside a labelled
Add/More button. Variant selection uses separate image, price, ownership and
quantity areas with the same theme colors and larger touch controls.

Paginated results have synchronized controls above and below the results,
including card search/pickers, image review, graded price review, proxy previews,
and public wishlists. Top controls appear when more than one page exists.

Binder, Deck, and Graded Collection tiles use small 64 px cover thumbnails
(80 px on larger screens), beside the list information. Their galleries and
detail headers use the same compact cover sizes; uploaded files are preserved.

An administrator opening a set initializes its confirmed variants as missing,
without importing or inferring ownership from another list. Subsequent visits
preserve ownership. Edit Owned copies to record ownership, or enter zero to mark
the variant missing again. The existing required count is not editable here.
Additional Custom variants can be selected explicitly for printings in that set.

Guests can browse set Collections and their variant statuses without writing
anything. Guest reads do not initialize lists. Binders explicitly shared by the
administrator are also viewable by guests. Decks, Custom Entries, and all
changes require administrator login.

## Pokédex visibility

The Pokédex starts hidden from guests. The administrator can publish or hide it
with the eye button on the Home Pokédex tile or at the top of the Pokédex page.
When published, it appears in guest Home and collection navigation. Guests can
browse language collections, species, preferred cards, available official
printings, prices, details, and enlarged images. Preference and ownership changes
remain restricted to the administrator. Private custom cards and variants are
excluded from public printing lists.

Hiding it blocks guest overview, species, and printing API requests immediately;
already-open guest pages recheck visibility every 15 seconds. Publication is
stored in the existing settings table and survives restarts/backups. Existing
cards, ownership, preferences, and database schema are unchanged.

The Graded Collection Home button is always available to guests, independently
of portfolio-price loading. Its destination lists only published collections.

## Decks

Decks use the same independent variant entries and quantity controls. Target
sizes are 20, 40, or 60 cards; formats are Casual, Standard, Expanded, or Unlimited.
The screen reports total required copies, owned copies, and composition.

The format is a list setting, not a claim that the checklist has been certified
legal. No collection copy must be reserved before adding a card or increasing a
Deck quantity. The old conversion, physical-allocation, and comparison screens
are not the active Deck workflow.

## Custom Entries

`/custom-entries` manages user-defined variants separately from official catalog
information. Select a database card, enter a variant name, and optionally enter
a manual unit price in EUR. The manager shows the printing, name, Custom marker,
price, and number of list entries using it.

Names are normalized for duplicate detection. An official variant cannot be
renamed or replaced through the custom-variant endpoints. A used Custom variant
cannot be deleted until its entries are removed from the lists that use it.
Renaming or repricing a Custom definition updates its label/value wherever used;
ownership and required quantities remain local.

Unpriced Custom variants remain visibly Unpriced. The app does not silently
borrow an official finish's market price for an error card.

## Pokédex

The Pokédex recognizes every matching official printing in the visible local
catalogue, including brief imports whose Pokédex metadata has not been enriched
yet. The overview and species card lists share the same matching rules. Explicit
source Pokédex numbers take priority; known English/German species names provide
a conservative local fallback, including owner names, regional forms, and mixed
Pokémon cards. Trainer and Energy cards do not complete Pokémon entries.

Collector form/promo titles such as Wellspring Mask Ogerpon, Surfing/Flying
Pikachu, and lettered Unown also resolve locally, including Japanese rows added
after an English-only backfill. Matching uses explicit aliases, not arbitrary
species-name substrings. Existing **Pokémon SP** rows count as Pokémon even if
an older import saved an empty form mapping; future imports normalize them to
Pokémon and retain `SP` as a subtype. These read-time fixes do not change card
identities, ownership, preferred cards, or the database schema.

Select **Pokédex collection language** to open a separate collection for each
card language enabled in Settings. Progress and available cards use only that
language: owning a Japanese card never completes an English entry. The language
is kept in the URL across reloads and navigation between Pokémon.

TCGCollector's detailed card categories also describe mechanics and artwork.
The Pokédex recognizes Full Art Pokémon, GX/EX/ex, V/VMAX/VSTAR/V-UNION, regional,
Delta, Trainer's Pokémon, Ultra Beast, and other known Pokémon printing labels.
Legacy category strings ending in a comma are supported. Pokémon Tools and other
Trainer/Energy cards remain outside Pokémon completion, even if they carry a
species name or a published dex reference. Known form and promo titles such as
Origin Forme Dialga/Palkia, rider Calyrex, and Special Delivery cards also resolve
when card-detail metadata is unavailable.

Existing rows with these categories or an empty stored form mapping become
visible immediately after deploying this fix. A database reimport, reset, or
schema migration is unnecessary. New detail imports store `Pokemon` as the
supertype and retain the more specific source category in the subtype list.
Card IDs, variant IDs, checklist quantities, preferred selections, and uploaded
images keep their existing identities.

Open a Pokémon and use **Set preferred** below a card to choose the printing you
want for that language's collection. The preferred card is shown in the overview
and saved independently for each Pokémon, language, and completion mode. Only
cards of the selected language and matching species/form can be chosen.

Use **Owned in English/Japanese Pokédex** beside the preferred card to mark or
clear ownership for this Pokédex collection. These marks do not change any
Collection, Binder, Deck, or other language's progress. Choosing another preferred
card resets the previous manual mark. Clearing the preference also clears that
mark and leaves the Pokémon incomplete.

The green checkmark, Owned/Missing filters, completion count, and proxy ownership
filter require an available preferred card explicitly marked owned here. Owning
any variant in Collections, Binders, or Decks does not complete the Pokédex,
including when that printing is selected as preferred. Existing manual marks
are retained. Inventory copy counts remain available as separate metadata.
A printing remains one available
printing regardless of variants or the number of lists using it. Other users'
lists never affect your completion.
For a printing tracked in current checklists, those quantities take precedence
over legacy inventory. Untracked legacy inventory remains readable without
counting the same printing twice across the two storage systems.

Checklist edits, additions, and deletions refresh the Pokédex automatically.
Species pages load all result pages for the selected language. Preferred choices
and ownership marks are saved in the existing per-user settings table and remain
part of normal SQLite backups; this update requires no schema migration or
database reset. Reading the Pokédex does not rewrite stored cards or infer
ownership in other lists. TCG Collector detail imports retain all published
Pokédex numbers.

The overview, language list and species cards refresh every 30 seconds while
open, so cards added during a sync appear without a manual reload. Species pages
default to **Release: Newest first**, also offer oldest-first, price and ownership
sorting, and show each card's own language-specific set release date. Higher
numbers sort first within the same set when newest-first is selected. Unknown
dates are labeled explicitly and remain last; dates are displayed as calendar
dates without timezone shifts.

## Home Pricing

Home shows exactly two ownership counters:

- **Unique cards owned** counts each language-specific card printing once across
  Collections, Binders and Decks when any included variant has an owned copy.
  Multiple finishes or appearances in several lists do not increase this count.
  Different card printings and languages remain separate cards.
- **Total cards owned** sums owned quantities across the included lists and
  variants. Partial quantities count; required-but-unowned copies do not.

Guests get these same counters scoped to visible official Collections, public
Binders, and published Graded Collections. Private lists, Decks and other owners' records cannot increase guest
counts. Both counters are derived from existing checklist entries; no schema,
saved quantities or prices are changed. Pokédex-only manual marks remain separate.

Home greets the visitor with **Hello, Trainer!** (or the administrator's saved
trainer name). Its centered headline shows the full owned-card value across
Collections, Binders, Decks, and graded cards, with smaller category values below it.
Colored icon navigation and the Home background, accents, and focus outlines
respect the theme selected in Settings. The administrator can start the existing
scraper sync from the Home header.

Guests see only official Collections available in the public catalogue and
Binders and Graded Collections marked visible to guests. Private lists, Decks, other owners' lists,
and unavailable official sets contribute no values, quantities, counts, or
unpriced-copy totals. Guest navigation and the breakdown omit Decks. The summary
API computes this scope before returning totals, sends `Cache-Control: no-store`,
and the Home page refreshes every 30 seconds. Login/logout uses separate cached
queries. A failed summary request shows an error and a dash instead of a false
zero or stale private value.

Missing copies do not contribute to owned value. List ownership is independent,
so the same printing marked owned in multiple lists contributes according to each
list's owned quantity. Home does not deduplicate physical copies. Unpriced owned
copies are counted separately and excluded from the price. This update reuses
existing list visibility, entries, and settings; no database schema change or
reset is required. Catalogue data continues to come from the scraper.

TCG Collector supplies TCGplayer quotes in USD cents. The scraper retains each
printing's original market/low/mid price in source dollars; USD quotes are usable
even when EUR is selected. Legacy Cardmarket prices and manual overrides remain
EUR-based in storage. Missing quotes are not borrowed from another variant, and
converted values never overwrite original card prices.

The administrator selects one shared display currency and **SLSP exchange rates**
table: **Devízy** (non-cash, default) or **Valuty** (cash). Guests read only this
public pricing configuration and cannot change it. Hover, focus, or tap a price
to inspect its original quote, bank-buy value, bank-sell value, median, and rate
date. Card, list, and portfolio amounts use the same conversion.

The displayed median is calculated after conversion:
`median = (bank_buy_value + bank_sell_value) / 2`. SLSP publishes foreign-currency
units per EUR, so USD-to-EUR divides the dollar price by each published USD rate.
The ECB middle column is not used. Cross-currency conversions go through EUR
with both sides of the spread. Same-currency prices remain unchanged, and totals
retain conversion precision until final rounding. Catalogue API prices are
already converted; the browser formats them without converting again.

Rates come from the public feed behind [SLSP's table](https://www.slsp.sk/sk/kurzovy-listok).
Both tables and timestamps are cached hourly in the existing `settings` row
`slsp_rates_v1`. A failed refresh keeps saved values and marks them stale; repeat
failures use a short cooldown. Before the first successful fetch, required
conversion is explicitly unavailable. The currency selector lists complete
quotes from the selected bank table. JPY is also listed with Valuty selected,
but yen conversions explicitly use Devízy because SLSP publishes no yen cash
quote. The backend requests `Exchange` and `Banknote` feeds separately; SLSP's
`All` feed omits currencies missing from either table, including JPY. Existing
cached tables refresh once to include the full feeds. Full SQLite backups include the rate cache
and preferences. No schema change or database reset is needed.

When the selected currency is not EUR, `price_quote.eur_quote` contains a separate
EUR valuation from the same original quote. Prices appear beside every card in
grids, rows, pickers, dialogs, previews, and the Pokédex. Both values have their
own bank buy/sell tooltip. Portfolio totals aggregate precise amounts in both
currencies before rounding; the browser never converts a rounded JPY amount
back into EUR.

**Cross-language price fallback** is a shared administrator setting, also exposed
through the public pricing configuration. A missing native quote can use a
native English quote, with `fallback_language`, source card ID/name, and an
**EN fallback** badge. Matching first uses a shared source card ID; Collector's
different regional IDs instead require an unambiguous full-name, artist and HP
match (plus regulation mark when present). Missing or ambiguous counterparts,
custom cards, and incompatible or ambiguous printings stay unpriced. Native
quotes always win. Existing tracked English fallback fields remain supported.
Turning the switch off immediately suppresses borrowed values, including saved
ones, and excludes them from totals without rewriting catalogue data.

## Implementation

- [Checklist storage](../backend/models.py) uses `card_variants` and
  `checklist_entries`; each list stores its own required/owned quantities.
- [Checklist domain logic](../backend/services/checklists.py) handles variant
  freezing, duplicate-safe additions, official set initialization, and values.
- [Checklist API](../backend/api/checklists.py) is mounted at `/api/checklists`.
- [Uploaded artwork](../backend/services/card_image_overrides.py) stores permanent
  corrections in the existing binary image table; the
  [image editor](../frontend/src/components/checklists/ImageOverrideEditor.jsx)
  uploads and resets printing/variant artwork.
- [TCG Collector import](../backend/services/tcgcollector.py) reads set membership, artwork, available printings, and USD prices.
- [Variant parsing](../backend/services/tcgdex_variants.py) preserves
  detailed identities and selects exact variant prices.
- [Checklist screens](../frontend/src/components/checklists/ChecklistPage.jsx)
  share the same ownership controls across Collections, Binders, and Decks.
- [Variant picker](../frontend/src/components/checklists/VariantPicker.jsx)
  separates inclusion from ownership.
- [Home](../frontend/src/components/checklists/ChecklistHome.jsx) uses the
  checklist summary, not legacy inventory or product valuations.

Existing product/trade inventory journals are not automatic ownership-sync
sources for these independent checklists.

## Verification

From `backend/`, run `python -m unittest discover -s tests -p test_checklists.py`.
The focused browser cases are in
[frontend/tests/visual/checklists.spec.js](../frontend/tests/visual/checklists.spec.js).
The [container smoke test](../scripts/test-container.sh) exercises the real API,
including defaults, duplicate preservation, custom-variant availability,
independent ownership, and Home values.


## Selecting multiple cards

Hold a card image for half a second on a phone, or use **Select cards** on any
screen. Once selection mode is active, tap cards to toggle them. A scrolling
movement cancels a hold. **Select visible** toggles the current filtered/page
selection; earlier page selections remain selected. **Done** exits selection.
Changing the current list or language clears selection.

The shared toolbar offers actions appropriate to the current view:

- Collections: hide/restore variants, mark owned/missing, add to cart, proxies.
- Binders and Decks: remove entries, mark owned/missing, add to cart, proxies.
- Card Search / Add Cards: add missing variants to the selected list or add
  default official variants to the cart (up to 200 at once).
- Graded Collections: remove entries or add the same variant/company/grade to
  the cart.
- Pokédex: mark preferred cards owned/missing, add preferred cards to the cart,
  or print selected entries from one chosen generation. Entries without a
  preferred card cannot be marked owned. Species printings support selection
  and adding default variants to the cart.
- Shopping cart: mark/clear availability on this device, or remove entries from
  the editable session/admin cart. Shared admin windows remain read-only.
- Wishlist: remove selected entries or add default variants to the cart.
- Custom Entries: print proxies for selected custom variants.

Guests can select cards for cart/proxy actions but cannot edit another person's
inventory. Remove and clear-ownership actions ask for confirmation. Hiding is
reversible and only affects collection visibility/completion, not owned copies.
Selection is by exact printing, language and variant wherever a view separates
variants. General catalogue cards use their first official variant when adding
to the cart; the button says this explicitly and the cart still allows editing.

New bulk inventory endpoints validate the whole selection before changing any
rows and commit once. Existing quantity drafts are flushed before a checklist
bulk action. Variant selection uses themed pressed buttons instead of checkboxes.

## Verified primary expansion repairs (November 28)

The card's primary expansion is read from TCG Collector's card tile symbol or
exact expansion/number title. Prize Packs, calendars, Burger King lists and WC
Decks can share an original card ID: list membership must not overwrite that
card's primary expansion. Sync manifests retain the additional memberships.

The offline startup repair includes 1,240 source-verified English assignments.
It corrects Moltres 51449 to Phantasmal Flames (014/094), plus verified shared
printings previously assigned to promotional lists. It creates a timestamped
SQLite backup before changing anything, preserves card IDs, variants, images
and ownership, and runs once per verified revision on existing installations.
No schema replacement or full sync is needed.

This is **not** a completed audit of every imported card. TCG Collector returned
HTTP 403 on later catalogue pages during the November 28 audit. The complete
metadata-only audit is resumable and uses the normal paced scraper (120 cards
per page, no price/image requests). Run inside an updated container:

```sh
docker compose exec app python scripts/audit_card_sets.py --languages en ja
```

The default is a dry run. To apply the fully verified results with a backup:

```sh
docker compose exec app python scripts/audit_card_sets.py --languages en ja --apply
```

Use the same command later after a refusal; saved pages are retained in
`data/set-assignment-audit/`. A refusal or incomplete/ambiguous catalogue stops
without applying partial results. If the source catalogue changes its total
while an audit is paused, start with a new `--checkpoint-dir` instead of mixing
catalogue versions. Other supported languages can be listed explicitly.


## Price sorting and searchable official sets

Collections, Binders and Decks offer **Card price: low to high** and
**Card price: high to low** in the card sort menu. Sorting uses the displayed
unit price of each variant rather than the total value of its owned copies.
Unknown prices remain last in both directions.

Card Search and the shared Add Cards picker offer the same choices. They sort
the entire matching catalogue before pagination, using the lowest available
variant price shown as "From" on each card. Language, set scope, publication
rules and the configured English-price fallback still apply. Graded Collections
and individual Pokemon printings retain their existing price sort options.

The **Source official set** picker supports typing part of a set name,
case-insensitive filtering, keyboard arrows/Enter/Escape, and clearing back to
**All official sets**. Options follow the selected card language. Filtering set
names happens locally without issuing scraper requests.

Desktop cards keep their identity at left and prices/tags at right. Narrow phone
cards stack those details. Reserving the scrollbar space prevents the background
grid from shifting when card details open. The owned Pokédex badge is drawn over
the preferred artwork.

The price-sort implementation reads lightweight identity/price projections and
loads full card details/artwork only for the requested page. A disposable local
cache expires after 30 seconds and invalidates when SQLite/WAL files change.
On the imported 51,476-card snapshot, a name-filtered sort took about 0.24 seconds;
repeated full-language sorts took around 0.4-0.5 seconds. The first full-language
sort after cache invalidation can take several seconds to prepare its projection.
It does not fetch individual card prices from upstream websites.

## Manual graded card values

In a Graded Collection, administrators can use **Set price** (or **Edit price**)
on a saved slab to open a small price editor. The amount is per graded card;
choose its currency and save. A **Manual price** badge identifies the override.
Guests see the converted value on published graded collections, including EUR
alongside a non-EUR display currency. Totals use the manual value and owned slab
quantity with the existing conversion/rounding rules.

**Use fetched price** removes the override and restores the saved guide value,
or an unknown price if the website has not supplied one. Manual values survive
source price refreshes and edits to quantity, certificate or notes. Changing the
printing, variant, grading company or grade clears the old condition's override.

The override belongs only to that graded collection entry. RAW prices, other
copies of the card and cart market estimates are unchanged. It is saved beside
the entry's existing metadata in the Settings table, so ordinary database backups
and restores preserve it. Existing installations need no schema migration.


## Browsing card details

Card Search, Collections, Binders, Decks, Graded Collections, Pokemon printings,
Wishlist and the shopping cart offer previous/next controls within card details.
They follow the filtered card order. Collection variants and individual graded
entries have separate positions even when they refer to the same catalogue card.
Hidden entries stay excluded unless the active filter includes them.

Phone users can swipe horizontally over the image or the detail content. Vertical
scrolling and form controls retain their normal behaviour. Enlarged previews also
support navigation at normal size; when zoomed in, dragging pans the image. Pinch
zoom and the background scroll lock remain active. Ends do not wrap around.

Card Search continues across server pages without closing details. It loads only
the neighbouring page as needed, disables navigation while that page is loading,
and keeps the current card open if the request fails. Revisiting a cached page
does not require another request. Other lists preserve the order from when the
dialog opened so a background ownership update cannot lose the current place.

Unsaved variant choices, custom variant text and Wishlist editor drafts stay with
their own card while moving backwards and forwards. Browsing does not apply or
save those edits. Closing the dialog discards its unsaved drafts as before. Cart
navigation and availability marks do not change collection ownership. This is a
frontend change and requires no database migration.


## Shared-cart history

**Share editable cart** creates one live cart for everyone holding its link or
QR code. It can start empty. Visitors can add/remove exact variants, change
quantities, grading conditions, buy prices and the buy percentage. Concurrent
updates use revision checks and retry against the latest cart rather than
overwriting another visitor's additions. Open carts check for changes every
five seconds. These changes never update collection ownership or catalogue prices.

The sharing dialog chooses whether available-copy counts are **Shared with
everyone** or **Separate for each device**. Multiple requested copies have an
available-copy counter from zero to the requested quantity. Personal carts and
read-only snapshots keep their existing per-device availability marks.

Editable shared carts open separately for admin and guests, preserving each
person's personal cart. **Clear shared cart** confirms removal of all shared
contents, while the same link/QR and cart-history entry remain usable. Cards can
then be added again. **Empty cart** on the personal cart clears only that cart.
Deleting a shared cart is an admin action in Settings. Guest-created carts
expire seven days after creation even when edited; admin-created carts have no
automatic expiry. Existing snapshot links remain read-only.

**Cart history** on the cart page lists admin-managed carts for the admin, or
links created/opened on this browser for guests (up to 100 unexpired links).
Anonymous visitors cannot enumerate other people's shared links. The admin
history on the cart page has no delete controls; deletion remains in Settings.
**Purchases** opens the separate purchase history. Creator metadata, editable
mode and revisions reuse the existing Settings storage without a migration.

Admins can manage shared links and QR snapshots in **Settings → Cart history**.
The list includes creator, creation date, expiry, card/entry counts and stored
record size, with newest/oldest and creator A–Z/Z–A sorting plus an Admin/Guest
filter. Card details and current market/buy estimates load when a record is
expanded, rather than pricing every saved cart while loading the history.
Pagination appears above and below the list.

New snapshots record the authenticated admin username at creation, or **Guest**
for anonymous visitors. Cart snapshots exported from saved views use the same
metadata. Older snapshots infer only Admin/Guest from their expiry; no username
is invented. Creator account metadata stays private to the admin history.

Deleting a shared cart requires confirmation and removes its snapshot and expiry
index records. Its link and QR code then return a **Cart doesn't exist** window.
The admin's permanent cart, recipient carts already imported, inventory and
purchase history remain intact. Deleted SQLite records become reusable database
space; deletion does not require rebuilding the database. Guest snapshots retain
the existing seven-day expiry and bounded automatic cleanup. Admin snapshots do
not expire automatically.

Missing or expired shared links display that same window for guests and admins;
temporary connection errors offer a retry. Neither error replaces the recipient's
existing cart. Shared and regular cart grids fit their available container width,
and the Available here label stays on a single line on phones. Everything reuses
existing Settings records, with no schema migration.

## Saved live views and cart snapshots

The view buttons are available in these locations:

| Page | Button and placement |
| --- | --- |
| Card Search (`/search`), browse mode | **Save view**, beside **Select cards**, below the filters. |
| One official Collection (`/collection/:setId`) | **Save view**, beside **Select cards**, below the filters and summary. |
| One Binder (`/binders/:binderId`) | **Save view**, beside **Select cards**, below the filters and summary. |
| One Deck (`/decks/:deckId`) | **Save view**, beside **Select cards**, below the filters and summary. |
| One Graded Collection (`/graded/:listId`) | **Save view**, beside **Select cards**, below the filters. |
| Saved views and an opened view (`/views`, `/views/:viewId`, shared views) | **New view**, at the top. The editor has **Save view**. |

There is no view-creation button in Add Cards / Select Database Card windows,
on the Pokedex overview, or while Card Search targets a Binder/Deck for adding
cards. The remaining Save view and Select cards buttons share an aligned action
row and wrap together on narrow screens.

**Save view** is beside the filters in Card Search, Collections, Binders, Decks
and Graded Collections. The **Saved views** navigation tab also creates views
with language, official set/list, search, ownership, variant text, price bounds
and sorting. Bounds retain their chosen currency; displayed prices follow the
administrator's display currency, including the EUR companion and configured
English-price fallback. Unknown prices do not match a numeric price bound.
Catalogue ownership filters use the official collections. List filters use that
list's ownership; partially owned entries match both Owned and Missing. Collection
visibility and exact printing/language/variant matching follow the normal pages.

Guest views use sessionStorage, like the temporary guest cart. Admin views are
stored under `saved_view:<user>:<id>` in Settings, survive restarts and full
backups, and are available on other devices after login. Concurrent admin edits
use revision checks instead of overwriting a newer copy. There is a limit of
100 named views per account/session.

View headings and saved-view tiles show **Created by Admin** or **Created by
Public**. This describes who created the view, rather than its source collection
or its publication state. Newly saved views keep their creation timestamp when
edited. Admins can see that date; public live-share responses omit the creation
timestamp entirely for guests, including requests with an invalid login token.
Public shared copies receive a server creation timestamp when the share is
created. Older views/shares without a recorded creation date show **Creation
date unavailable** to admin instead of substituting their last edit date.
These fields reuse the existing Settings records and need no database migration.

**Share live view** creates a link and downloadable QR code. Recipients can
**Import view** to copy its filters, or **Merge view** with one of their own.
The merge dialog explicitly chooses cards matching either view or both views,
and whether to create a new view or update the selected one. Exact duplicate
printing/language/variant/grading-condition combinations appear once. Nested
merge logic is retained; it is not flattened into a different filter. Imports
copy filters rather than following the sender's later edits to those filters.
Their matching data remains live. At most 20 filter sources and five merge
levels are supported.

An admin's direct live share follows edits to that saved view; deleting the
view revokes its direct share links. Guest links expire after seven days. Public
links expose public catalogue cards and require source binders/graded collections
to remain published. Private sources and decks can instead use **Share as cart**.
Unpublishing a source revokes guest access immediately at the API, including when
an older link is reused. Private custom cards, notes and purchase costs are not
published through live view links.

**Share as cart** captures the currently matching official variants/conditions,
with one copy per match, as a fixed snapshot. It creates the existing cart link
and QR code: guests import it into their session cart; admins open a separate
cart window without replacing their permanent cart. The limit is 200 entries;
an oversized view must be narrowed, and is never silently truncated. Later
changes to filters, ownership or catalogue membership do not change that list.
Market estimates still use current cached prices when the cart is opened.

View results show **Cards** and **Estimated value** for the entire filtered view,
across all pages. Each distinct printing/variant/grading condition counts once,
with one copy valued per row; owned/required quantities do not multiply this
estimate. Unknown prices are excluded from partial estimates and their count is
shown. An entirely unpriced view shows Unknown; an empty view shows zero. Prices
use the selected currency, the normal EUR companion, configured English fallback
and manual graded prices. Native amounts are summed before rounding/conversion.

The estimate loads separately from the card grid. Cards retain **Add to cart**;
shopping availability buttons, their dropdown and their explanatory text have
been removed from views. Device-local availability counts remain in the cart.

**Add view to cart** adds one copy of every matching official variant/grade
across all pages directly to the current guest session or saved admin cart. It
does not create a share link. Matching lines combine quantities; existing manual
buy prices and the cart's percentage are retained. New lines can keep imported
buy prices. The operation validates every card and the 200-line / 99-copy limits
before saving, so a failed add cannot leave part of the view in the cart.

Live pages read cached database data every 30 seconds while open; they do not
start scraper or sync jobs. Only the displayed page materializes full cards and
images. Ordinary views project variant identities without decoding every price
record. Price bounds/sorting use the existing lightweight price projection. A
copy of the imported 51,476-card database resolved a filtered Ninetales view in
about 0.2 seconds and the full English view (48,258 variants) in about 1 second
without other test load. Broad price-filtered/sorted views can take several
seconds on their first uncached projection; loading indicators remain visible.

## Graded slab photos and purchase costs

Each graded record has an optional **Purchase cost per slab (private)** and its
original currency in the card editor. It is distinct from fetched or manually
estimated value, survives record edits, and never changes collection valuation,
RAW prices or cart estimates. Public list/view responses omit purchase-cost
fields entirely. Admins see converted cost with the normal EUR companion.

Open **Slab record / photos** (or the card name) to upload front/back photographs.
The photos belong to that entry, even when other slabs use the same catalogue
printing. Catalogue artwork and corrected variant images remain intact. Photos
can be enlarged and independently replaced; deletion requires two confirmations.
Published graded collections expose their slab photos to guests, with publication
checked on every image request and `Cache-Control: no-store`. Admin/private images
use authenticated blob requests, with bearer tokens kept out of image URLs.

Uploads use the existing 12 MiB / 40 MP limits, EXIF orientation correction,
metadata stripping and JPEG normalization to a maximum 1400 px edge. Separate
`uploaded-slab-photo:<entry>:front|back` binary records reuse ImageCache, while
purchase metadata reuses the graded entry's Settings record. Normal full SQLite
backups/restores include both. Catalogue-only exports and regenerable image-cache
clearing exclude slab photographs. Deleting an entry/list removes its photos;
Settings > Delete my card photos also includes owned slab photographs and keeps
its two-warning flow.

These features add no tables or columns and do not change the SQLite schema
version. Existing databases can start with the new application files; no reset,
manual SQL or reimport is required.


## Preferred Pokedex card controls and filtering

The preferred-card panel keeps Card details, Mark owned and Add to cart in a
spaced action group with matching 44 px heights. Controls wrap on smaller screens
and stack on phones. Add to cart is available to both admin and guests when a
preferred card exists; it opens the normal variant/quantity picker for that exact
printing and language and does not mark the Pokemon owned.

**Missing & preferred** in the overview shows only entries with a valid preferred
card in the selected language that have not been explicitly marked owned in that
Pokedex. It combines with generation, forms and search filters, excludes stale or
unavailable preferred-card references, and stays selected when returning from
card details. Marking a preferred card owned removes it from this filtered view.
Overall completion totals retain their existing meaning. No schema changes are
required.

## Card price and number ranges

Official collection details and the card printings on a Pokemon's Pokedex page
have **Card price (currency)** From/To fields. Bounds include both endpoints,
use the converted price displayed on the card, and can be left open at either
end. Unknown prices are excluded only while a price range is active. Invalid
or reversed bounds show a validation message. Filtering does not start a sync
or write ownership.

Only official collection details have **Card number** From/To fields. Use
printed numbers such as `001` or `TG01`; numeric padding is ignored for
comparison and the total after `/` is omitted. Prefixed numbers remain distinct
from unprefixed numbers. Number and price ranges combine with the existing
search, ownership and sort controls. Collection sharing and Save view preserve
the ranges. Pokedex price ranges survive reloads through the page URL. Binders
and decks do not gain these range controls. No database migration is required.

## Live Pokedex preferred-card views

Use **Saved views > New view > Source: Pokedex preferred cards** to choose its
language, generation, grouped/forms mode, form family, search and owned/missing
filter. There is no Save view button on the Pokedex overview. A Pokedex view
includes only entries with a valid preferred printing in that language. It reads
current preferences on every refresh: changing or removing a preferred card
changes the view; explicitly marking that preferred card owned updates the
owned/missing results. Owning another variant in a binder or collection does not
complete this Pokedex goal. Stale, deleted, mismatched-language or mismatched-form
preferences are excluded.

The view editor offers **Pokedex preferred cards** as a source, with **All
preferred cards**, **Preferred marked owned** and **Preferred missing** ownership
filters. Each preferred printing contributes one default confirmed official
variant, matching the existing Pokedex-to-cart action; duplicate printings are
listed once. **Share as cart** exports a fixed snapshot through the usual link
and QR dialog. Later preference/ownership changes update the live view but not
an already exported cart. Cart snapshots retain the 200-entry limit.

Admin views remain permanent, guest views stay in their browser session. A live
public share requires the Pokedex to remain published; hiding it revokes access
to its shared views and guest cart exports at the API. An admin can still export
a private Pokedex view as a cart snapshot. All data uses existing Settings and
UserSetting records, without changing the database schema.

## Compact card actions and loading

Catalogue, collection, binder, deck, graded and saved-view tiles use the same
card-image proportions, with artwork filling the tile width up to a sensible
maximum height. Metadata stays beside the price and variant tags on desktop;
narrow phone tiles stack it. Card Search actions follow the metadata directly,
without a reserved empty area above the buttons.

Add-to-cart actions use a consistent green style across themes. Official
collection cards place Add to cart beside Owned copies on desktop. Replace
image is an icon with a tooltip and accessible label; in official collections
it sits over the image. Binder/deck ownership and image/remove actions are
grouped together. Phone icon targets remain 44 pixels, with rows wrapping when
space is limited. Graded price/edit/delete actions use the same compact icons.

In Add Cards for a binder/deck, each eligible card has one selection button at
the top-left of its artwork, available before entering selection mode. It has
an opaque background and a 44-pixel target; the bottom duplicate is removed.
After selecting cards, Select visible and Add Missing Variants still operate on
the same selection. Selecting a single database card for an editor retains its
ordinary Select action.

The **Add** button adds a card with one variant immediately as one required,
zero-owned copy. For multiple variants it opens a compact variant selector with
the existing quantity/ownership controls. Clicking the card name still opens
full information; closing that information preserves choices in the compact
selector. Official collection management and graded-card selection keep their
existing flows.

Loading indicators reuse the floating Home button's Poké Ball artwork and spin
without visible text. Screen readers retain a descriptive loading label, and
reduced-motion preferences disable the rotation. Removing a cart entry or
discarding/restoring a corrected image requires confirmation, alongside the
existing list, graded-card and purchase-history deletion confirmations. These
display changes do not alter the database schema or stored card data.


## Saved-view visibility and adoption

Saved views show card count, estimated price and cart actions without an owned
counter on each card. Exact-variant spare-copy availability remains available
through the existing exclamation hint. Source ownership filters still work.

An admin view has an eye toggle, green when visible and red when hidden. Hiding
revokes its existing live links for guests; publishing restores the same links.
Published admin views also appear under **Published views** on the guest Saved
views page and open through their regular `/views/:viewId` URL. Guests can open,
import, merge or add them to their cart, but editing/deleting the original stays
admin-only. Session views remain separate. The published list refreshes every
30 seconds and omits hidden views and views whose binder, graded collection or
Pokédex source is private. Publishing a view does not publish a private source.
The hidden eye is always red, including themes with a different accent color.
Existing views retain their visibility and public session views stay visible by
default. Only the admin can adopt a public shared view. Adoption saves it to the
admin account, removes its automatic expiry, and gives the admin control of the
same shared link. The adoption dialog states this before applying it. Ordinary
Import view still creates an independent copy. Creation dates remain admin-only.

## Pokédex search and homepage value

Pokédex searches retain the existing layout. Typing is debounced for 250 ms and
superseded HTTP requests are cancelled. Inventory aggregation looks up owned
printing IDs instead of scanning the entire card catalogue a second time, and
only returned preferred cards are priced and checked for image overrides. Tests
exercise name/number searches against 48,000 bilingual catalogue rows with a
one-second query budget.

The homepage has a **Pokedex** value tile for visible preferred cards explicitly
marked owned. The same printing selected in grouped and form modes counts once.
The tile uses normal pricing/currency/fallback rules, identifies unknown prices,
and is hidden from guests while the Pokédex is private. Its value is included in
the large portfolio total and future portfolio valuations. Guest totals include
it only while the Pokédex is published. Physical card counters still follow
recorded list quantities. Preference and ownership changes invalidate the home
value immediately. No schema migration
or rewritten inventory records are needed.

## Trade Binders hold owned stock

Every recorded copy in a Trade Binder is owned. New entries default to one owned
copy, including quick-add and bulk-add actions. The card grid and variant picker
have one **Copies owned** input (1–99); remove an entry when none remain. Separate
targets, ownership toggles, missing filters, completion bars and missing-value
totals are omitted for Trade Binders. The gallery and detail page show total
copies, variant count and estimated value, with unpriced copies identified.
Published Trade Binders show the same stock/value information to guests.

Exact printing/language/variant availability offers every owned copy to other
lists. Regular binders, decks and collections retain their existing ownership
rules. Planning targets are preserved internally when switching a binder into
Trade mode, so switching it back restores those targets without changing stock.

At the first startup after this update, existing Trade Binders are converted
once. Positive owned counts are retained; zero-owned entries use their recorded
copy target. A `before-trade-binder-stock-*.sqlite3` snapshot is created in the
configured backup directory before quantities change. A failed backup prevents
the conversion from writing data. Existing tables and constraints stay intact;
no schema migration or database reset is required.

## Binder Planner

Collections (`Collection` | `Binder Planner`), Binders (`Card List` | `Binder Planner`), and
the Pokédex (`National` / `Gen N <Region>` | `Binder Planner`) each include a tabbed **Binder
Planner** view featuring a 3D flipbook spread (opening with Page 1 on the right and ending with
the last pocket page on the left), configurable outer cover and inside page colors, and
full-screen viewing.

- **Sizes & locking:** Built-in sizes (`2×2` / 160, `3×3` / 360, `4×3` / 480, `4×3 XL` / 624,
  and `4×4` / 1024 cards) plus admin-created custom sizes in **Settings → General**. Binder size
  is locked by default; unlocking and shrinking displays a confirmation warning before moving
  overflowing items back to the unplaced tray.
- **Linked & merged sources:** Each Collection, Binder, or Pokédex scope can belong to one
  planner, while multiple sources can merge into the same binder book so it appears across all
  linked views. Binders start empty by default; Pokédex planners optionally include species
  placeholders when no preferred card is set.
- **Drag-and-drop & read-only ownership:** Drag or tap to place and swap cards or artworks.
  The **Show owned / missing** checkbox overlays live read-only status without allowing card
  additions or ownership edits. Guests see published planners in read-only mode.
- **Artwork library & PDF export:** Uploaded artworks are stored in the database and can be
  reused across binders with independent single-page (`1×1`..`cols×rows`) or 2-page spread
  (`up to 2*cols×rows`) sizing, zoom, and pan. **Export Art PDF** slices placed artworks into
  print-ready `63×88 mm` card tiles (A4 / US Letter).

## Scanner, image adjustment, and catalogue exports

The **Scanner** settings tab uses radio cards for **AI scanner** and **Image hash scanner**.
Choosing either enables the administrator-only scanner icon beside the cart icon on every
page, which opens the camera (Quick scan) and Batch scan options. AI provider, model, key,
fallback and diagnostic controls live in dedicated AI settings components and API routes;
switching to **Image hash scanner** keeps saved AI credentials intact and never calls an AI
provider.

The **Image hash scanner** builds 512-bit multi-region perceptual and CIE Lab color hashes
(illustration window, center subject, full card structure and spatial chroma across four
orientations) from locally cached card images, uploaded card corrections and downloaded
variant artwork for languages selected in **Settings → Data & Sync**. The derived SQLite index
lives at `data/image-hash-index/catalogue.sqlite3` (schema v2), separate from personal ownership tables.
Changing a card's image (uploading or removing an override, downloading/removing variant
artwork, undoing an artwork change, or caching a new catalogue image) automatically updates
its hashes without modifying your stored images. A configurable minimum match percentage
(recommended **75%**, range **50%–95%**) controls which candidates are returned so you can
review reprints, languages and variants before adding a card, and administrators can open
**Image Hash Lab** in **Settings → Scanner** to inspect contour detection, hash windows and
per-component candidate scores on test photos.

The earlier local OCR scanner (Tesseract, its catalogue index and language settings) has been
removed. A stored `scanner_engine` value of `ocr` is ignored and falls back to the AI engine.
Any leftover `data/ocr-index/catalogue.sqlite3` file is no longer read and can be deleted
manually.

Per-card cart actions now include a copy selector. An exact variant/condition
already in the cart shows its count and allows decreasing it, including removing
it at zero. These controls are also available in card details and scan results.
When no variant is selected, the selector sets how many copies to add; choose
the variant in the cart editor. Existing matching copies are shown separately in
that editor and can be adjusted without adding more. Collection ownership is
unchanged.

Binder/deck/graded cover uploads offer a square crop preview with drag positioning,
zoom, position controls, **Fit entire image**, and reset. The selected image is
re-encoded to a 1024px square before upload, avoiding oversized-dimension errors.
The source can be JPEG/PNG/WebP up to 32 MiB; only the processed cover is saved.

Catalogue export preparation runs as a background job rather than holding an
HTTP download request open. The UI polls preparation progress and then reports
download progress; exports can resume an in-progress job after reopening the
page. Metadata-only is the default for large libraries. Cached artwork and
uploaded official corrections remain optional, with the existing 2 GiB limit.
Finished temporary exports are removed after 24 hours by cleanup. Export files
retain the allowlist that excludes accounts, credentials, ownership, lists,
Pokédex preferences and other personal data. These features require no changes
to the existing personal database schema.

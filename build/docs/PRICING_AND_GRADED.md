# TCGCollector prices and Graded Collection

Regular cards, sets, Binders, Decks, search results, Pokédex, and RAW shopping-cart
items prefer a cached **PriceCharting RAW quote**, falling back to
**TCGCollector's TCGplayer USD quote** for the exact printing and finish.
**Settings > Pricing > Preferred RAW price source** can reverse this preference.
The selector uses available saved quotes; regular TCGCollector batch updates
continue on their schedule, and full grade tables/history use the PriceCharting graded guides schedule.
Initial RAW matching and daily bulk updates have their own PriceCharting RAW prices schedule; use Match & refresh RAW prices in Settings > Pricing to populate them now.
Manual **Sync** and regular-price refreshes also queue RAW matching after the
TCGCollector batches finish, retaining any selected collection/language scope.
Scheduled TCGCollector runs keep their independent timer and do not add an extra
PriceCharting run.
PriceCharting supplies **graded-card estimates**. TCGCollector also supplies
catalogue metadata and original card images. Changing providers preserves cached
quotes, graded guides, uploaded images, ownership, and existing database records.

## Fetching and matching

- **Sync** and scheduled price updates cover all cached cards in enabled
  languages, including unowned cards. **Settings → Data & Sync → Prices only**
  can refresh a chosen collection or all cached cards. **Settings → Schedules**
  controls regular and graded price intervals independently; the graded interval
  also controls its guide cache. TCGCollector
  prices are requested in batches, without opening each card's detail page.
  Catalogue-wide jobs checkpoint every 24 cards,
  yield to other queued work, deduplicate overlapping scheduled runs, and resume
  after restarts. Large catalogues and source failures can take longer than an
  interval; another overlapping copy of the same scheduled job is not started.
- Regular Card Search and card details use the shared preferred source and fallback. Guests
  cannot initiate source fetching. Market price is preferred, then mid/low price
  if unavailable; quotes from a different finish are never substituted.
- The graded-price schedule updates PriceCharting guides for saved graded cards
  and graded lines in the permanent admin cart. An explicit combined **Sync**
  also queues these guides after regular prices; scheduled regular-price runs
  do not trigger an extra graded run. Adding/editing a graded
  card or opening its grade guide also queues the published guide when needed.
  Guides share the durable sync queue; detailed jobs yield after two cards. Database loads
  are bounded to 400 cards per batch for large refreshes.
- Verified set and full guides are reused for the configured graded-price interval to
  avoid repeated source requests. Explicit guide refreshes and forced updates bypass
  this cache window; conversion still uses the shared bank-rate cache.
- PriceCharting product matching checks the set, normalized card name, collector number, and
  finish. Pricing includes full arts and secret cards; the reverse-image
  downloader's printed-count cutoff does not restrict pricing.
- English and Japanese PriceCharting set URLs are tried in their respective
  language sections. Unsupported languages or ambiguous graded matches enter
  review. For both providers, the English price-fallback setting remains
  authoritative: an English counterpart must be
  unambiguous, and borrowed quotes show **EN fallback**. Disabling the setting
  leaves missing localized prices unknown.
- Set grids include public pagination, beyond the initial 150 products. Full
  guides are read from the product's **Full Price Guide** table, not sale listings
  or change amounts. No paid API subscription is required for this scraping path.

PriceCharting can refuse automated requests. A refusal triggers the same paced
request/cooldown handling as image fetching. Verified cached PriceCharting guides
remain usable; older quotes show **Cached guide**. Without a verified price the
app displays a dash, and incomplete portfolio totals identify unpriced copies.
It never substitutes another grader's Grade 10 value or a RAW value for a slab.
The price guide and graded-card editor show the last fetch error, including
source refusals, separately from an unpublished price. A failed refresh keeps
the verified guide and its original check time; a successful retry clears the error.

**Settings → Pricing** explains an active Cloudflare verification challenge,
HTTP 403 denial, HTTP 429 rate limit, or HTTP 503 outage and shows the next retry
time. **Fetch Logs** stores the response classification and server retry delay.
Image and guide fetches use one serialized, paced requester, so a refusal stops
new requests from both features. Access denials/challenges pause for an hour;
rate limits for at least five minutes; service outages for at least one minute.
Longer `Retry-After` delays are respected. Waiting jobs retain their progress
and retry deadline across restarts without holding up TCGCollector sync jobs.
A provider block preserves product links and verified quotes; it does not prove
that a card match is incorrect.

A confirmed Cloudflare challenge requires PriceCharting to permit automated
access. The fetcher uses a browser-profile transport and can ask the optional FlareSolverr helper to attempt verification. Solving is not guaranteed; failures keep the provider cooldown. PriceCharting
also documents a [subscription API](https://www.pricecharting.com/api-documentation);
using that would require separate configuration/integration and an appropriate
subscription. No API token or subscription is assumed by this version.

To install these changes while retaining the existing database and data:

```sh
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

No database schema migration or reset is required.

Saved PriceCharting RAW guides can value regular cards under the shared source
preference. Missing quotes stay unknown unless a verified English
fallback is enabled. Source availability and published points vary by card.

## Reviewing a price match

Open **Settings → Pricing → Card pricing**. Its counters and paged review list
identify unverified variants used by your graded cards. Choose **Review price guide**, then
**Link exact product** to supply the corresponding PriceCharting card URL.
Choose the exact set, language, card number, and finish. Links are fetched in the
background and checked before they can supply a price. Product links are limited
to HTTPS PriceCharting Pokémon product URLs. A pending link cannot immediately
use a cached price for an unrelated product.
Section anchors such as `#completed-auctions` are accepted and removed before
saving the canonical product URL. Exact manual links, including newly saved
links awaiting verification, are fetched directly before any set-index lookup.
Re-saving the same verified URL preserves its cached prices during the refresh.

If the source uses a different set name or URL, expand **Match an entire set**,
choose the collection, enter its PriceCharting set URL in the same language, and
select **Save & fetch set prices**. This queues guides for graded cards from that collection without
changing its catalogue identity, variant images, or ownership.

Graded card information contains the **PriceCharting prices** panel. Its condition
selector starts at the saved slab's company and grade, with its saved variant
selected, and exposes the other published graded prices. Outside a saved slab,
the default condition is **PSA 10**.
The RAW comparison follows the shared preferred source and fallback. Changing this selector does not change
regular card values or saved slab grades.
**Refresh PriceCharting prices** retries the selected card's guide.

## Price history

Click a card's price (including its EUR companion) to open **Price history**.
Hover/focus still shows bank buy/sell conversion details. Graphs use the exact
variant and source, including the English counterpart when fallback is enabled.
TCGCollector RAW history accumulates daily observations starting with the first
price sync after this update; older PriceCharting RAW history is kept separately.
For graded cards, published Grade 7/8/9/9.5 and PSA 10 series are read from the
PriceCharting product page. Other conditions accumulate their own daily
observations as guides are synced; they never borrow a different condition's
history. A single point or unavailable history is shown honestly. One-month,
one-year and all-time ranges and a table of values are available. Historical
USD points are converted with current configured bank rates, not historical
FX rates. Guests can read cached source history without triggering scraping.
History and queue checkpoints live in existing Settings records and travel
with the database backup; no database schema migration is required.

## Companies and grades

The published guide distinguishes PSA 10, CGC 10, CGC 10 Pristine, ACE 10,
BGS 10, BGS 10 Black, SGC 10, and TAG 10. A missing entry remains unknown.

Prices labelled **Grade 1** through **Grade 9.5** are general grade estimates,
not company-specific values. Graded Collection uses these published estimates
for lower grades. The price tooltip and details explain the estimate without
adding badges beside individual prices or totals. Published Grade 7 and Grade 8
buckets also cover 7.5 and 8.5 respectively. Other unlisted half grades remain
unknown. See the [PriceCharting field definitions](https://www.pricecharting.com/api-documentation)
for the source's condition/company distinctions.

Original quotes are stored in USD. The existing administrator currency and SLSP
buy/sell conversion settings apply to RAW and graded quotes alike. The displayed
amount is the midpoint of the converted buy/sell values before rounding. EUR is
shown alongside other display currencies, and hovering exposes source, condition,
source-check time, and conversion details. Guests use the same currency settings.

## Graded Collection

Open **Graded Collection** from Home or the collection navigation. Create a group
such as "My PSA slabs", then select **Add graded card** and choose a database card
and variant. Each entry records:

- Grading company and grade; CGC 10 Pristine and BGS 10 Black Label are separate.
- Owned quantity, optional certificate number, and notes.
- The published graded value, RAW comparison, and converted total.

One certificate identifies one slab, so a certificate requires quantity one.
Without certificates, identical slabs can be grouped in a quantity of 1–99.
The same printing can be added more than once with different companies, grades,
or certificates. Editing or removing a slab leaves regular collection quantities
and other lists unchanged. The page offers card information, image enlargement,
search, sorting, and add/edit/remove controls; all entries represent owned slabs.

Graded groups are **private by default**. Use the eye toggle on a group tile or
**Publish** on its detail page to let guests view it without logging in. Hide it
again to revoke guest access to the page and cover image. Published collections
appear under **Graded Collection** in public navigation and contribute only their
own values and counts to the visible Home portfolio. Unpublished groups remain
excluded. No schema change is required; this reuses each list's visibility flag.

Cards use the same compact, responsive grid as regular lists, with grade badges,
graded/RAW prices, quantities, certificates, and image enlargement. Guests can
search, sort, zoom images, and open price-history graphs. Card notes remain
administrator-only, and all editing controls and mutation endpoints require
administrator authentication. **Share link** provides a URL and QR code that
preserve the current search and sort; sharing does not publish a private group.

The administrator's Home value includes a separate graded breakdown. Unique
cards remain deduplicated by printing across all categories; total copies include
owned slabs. Portfolio snapshots use the active checklist and graded values.
Existing historical snapshots remain historical and are not repriced retroactively.

## Existing databases and backups

No schema migration, new columns, or database reset is required. Graded groups
reuse the existing `binders` table with `binder_type = graded`; physical entries
reuse `binder_cards`. Their company/grade/certificate metadata uses existing
`settings` records named `graded_card:<entry ID>`.

PriceCharting guides, exact-product mappings, review state, and source-attempt
markers also use separate `settings` namespaces. Stable card/variant IDs and
existing uploads remain intact. A **full SQLite backup** includes graded records
and price guides, and restores them together on another installation. A list-only
JSON/CSV export is not a substitute for the complete database backup.

Rebuild the application image using the [deployment instructions](DEPLOYMENT.md)
and keep the current persistent database and data directories. New TCGCollector
RAW quotes populate on price sync. Graded PriceCharting quotes populate on sync
or when a graded card's guide is requested; unavailable quotes
remain unknown until they can be verified.


## Manual values for a saved slab

Use the lower **Edit graded card** pencil in a Graded Collection to edit the card
and its manual price together. The editor shows the saved manual price alongside
the fetched price for the selected grade. It saves a per-slab amount and its currency; the normal
site currency conversion, EUR companion value and graded portfolio totals still
apply. A Manual price badge distinguishes it from a fetched guide.

Use **Save graded card** to apply card and price changes together. **Use fetched
price** clears the manual input; saving then removes the override. Closing the
editor cancels unsaved changes. Price sync
and ordinary notes/quantity edits preserve the override. Changing its printing,
variant, company or grade resets the manual input, unless a new value is entered
for that condition before saving. Manual pricing is admin-only and limited to
Graded Collection entries; it never overwrites RAW catalogue prices.
Existing Settings metadata stores the value, so no schema migration is needed.


## Source indicators and manual prices

Card prices show a small source icon: chart for PriceCharting, library for
TCGCollector, and pencil for a manual price. Hovering the icon identifies it.
The chosen source is shared with guests and also used by sorting, price filters,
view estimates and list/cart totals. Native-language fetched prices are tried
before the optional marked English fallback. Graded values never use a RAW price
as a slab estimate.

In admin card details, the pencil beside an official variant price opens a compact
manual-price/currency editor. **Use fetched price** removes that override and
returns to the source preference. Existing graded manual-price controls work the
same way. Fetched values and their history remain saved and keep updating.
Manual prices and settings use existing Settings records; no schema change is
needed. Conversion-provider brands are shown in Settings, while card/home
popovers retain numeric buy/sell values and the rate date without bank branding.

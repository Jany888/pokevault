# Synchronization and selective refresh

Open **Settings → Data & Sync → Download progress & controls** as the administrator.
The page shows the current request phase, processed-card counts, queued jobs,
last job result, coverage for details/images/variants, and the last price update.

**Settings → Schedules** contains the interval, Automatic switch, next-run time
and **Run now** action for each data source. Discovery defaults to 24 hours;
full catalogue, regular prices, graded prices, metadata, local images and optional
reverse-holo lookup are independently configurable. See [fetch schedules](FETCH_SCHEDULES.md).

The main **Sync** button queues a PriceCharting reverse holo image refresh after
the catalogue update, across enabled card languages. It replaces eligible
automatic images, preserves uploads and dismissed entries, and sends uncertain
matches to review. A selected-collection catalogue sync limits its image refresh
to that collection. **Reverse holo images & review** on the same tab also offers
single-collection and optional companion-image downloads. These share progress,
cancellation, and the serialized queue, yielding after eight variants and between
collections. The Sync indicator remains busy while image work is queued/running.
Routine price syncs and scheduled discovery do not fetch these images.
See [Variant image downloads](VARIANT_IMAGES.md) for
eligibility, printed-count cutoffs, source availability, and manual review.

## Routine behavior

Manual combined Sync also queues **Download images to disk**, covering thumbnails,
large scans and set artwork in the selected scope. Existing database images and
corrections are copied locally; new original scans do not enlarge the database.
This phase yields in bounded slices, supports cancellation/resume, and reports
download/cache/failure counts. It is available independently in Settings.
See [local card image storage and restoration](CARD_IMAGES.md).

- The regular price schedule updates cached cards from TCGCollector in batches.
  Graded PriceCharting guides have their own schedule. Progress and cancellation
  use the same queue. See [Pricing](PRICING_AND_GRADED.md).
- Catalogue checks discover releases and fill incomplete set/card lists.
  Complete lists are cached, including a manifest for sets that share card IDs
  with another source list. Routine checks do not replace complete lists.
- Upcoming sets are checked through the set index every 24 hours by default. An empty
  set does not repeatedly request card pages. Once its published card count
  becomes positive, the next discovery check imports the cards.
- Missing card data fills in a separate background job, in slices of 40 cards.
  Each slice returns to the queue so waiting price jobs get a turn. Owned cards
  are prioritized, followed by preferred Pokédex cards; viewed search results
  receive their own prioritized, deduplicated requests.
- Complete details are not automatically refreshed on a monthly rotation.
  Missing/unsupported upstream fields can remain unavailable. Known empty
  lists in a completed response are distinguished from unchecked metadata.
  A successful selected-group response also records fields the source could not
  provide; automatic fill skips those cards thereafter. Coverage separates
  pending checks from checked/unavailable fields. Explicit Refetch & replace
  rechecks them. Network failures are retryable and never marked complete.
- All scheduler, Settings, and background-search sync jobs use one persisted
  queue. Restarted jobs resume; duplicate queued requests are combined. Successful
  price batches are not fetched again when a failed job retries.
- Three consecutive connection failures pause requests for at least five
  minutes. HTTP refusals retain the existing upstream cooldown. Pending jobs
  wait and retry; cached cards remain readable. Jobs can be cancelled while
  waiting or after the current request finishes.

Automatic missing-data fetching and upcoming-set discovery have separate admin
switches. Disabling one cancels its automatic queued/running work; explicit
manual refreshes remain available. The existing sync intervals are retained.

## Fetch or replace selected data

1. Choose one Collection or the entire catalogue in enabled card languages.
2. Choose **Selected card data**, **Sets & card lists**, **Prices only**, or
   **Download images to disk**.
3. For selected card data, choose details/Pokédex, catalogue artwork, official
   variants, or any combination.
4. **Fill missing data** leaves complete fields and other data groups alone.
   **Refetch & replace downloaded data** refetches the selected groups even when
   complete, after a review confirmation.

The **Prices only** scope control can fetch every cached card in the chosen
set or catalogue. Regular scheduled price updates also cover enabled catalogue
cards. Prices are refreshed without replacing card names, descriptions,
Pokédex identities, artwork, or variant definitions.

Refetching metadata replaces values actually provided by the source; omitted
optional fields do not erase existing information. Variant refreshes retain
stable variant IDs and existing checklist entries, and add newly discovered
official variants. Custom finishes and manual prices are preserved.

Artwork coverage counts downloaded catalogue image links. Artwork bytes are
downloaded by the image job and served from persistent disk; a first view can
fetch an image that has not been downloaded yet. Later automatic jobs use a
checkpoint to process new/changed cards and failed images rather than walking
the entire catalogue again. Explicit artwork replacement clears only downloaded cache
entries for those cards, so refreshed catalogue artwork can load again. Private
photos, uploaded corrections, and custom-image caches are preserved.

## Database compatibility

No tables or columns are added. Queue state, policy, checkpoints, and set
manifests use the existing settings table. Existing card/variant IDs, quantities,
list visibility, preferred cards, image uploads, and pricing history are kept.
Keep the existing database and persistent folders when updating application
files. Rebuild using the normal build overlay; no database reset or reimport is
required. The supplied database was inspected using a separate read-only copy.

The queue uses short SQLite transactions and locks beside the database file.
Keep the database directory on a local filesystem. Do not remove lock files to
force an overlapping job.

For incorrect original expansion names or Prize Pack checklist enrollment, see
[collection set repair](COLLECTION_SET_REPAIR.md).

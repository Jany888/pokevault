# Database performance and maintenance

The current app keeps catalogue cards and personal lists in one SQLite database.
The November 21 investigation found repeated ORM reads and an inefficient
catalogue join, so this update optimizes those paths without splitting files or
changing existing card/list/variant IDs.

## Findings from the imported snapshot

The supplied database contains 51,476 cards (23,401 English and 28,075 Japanese),
85,916 variants, 1,378 checklist entries, and 1,409 cached images. Its quick
integrity check passed. A consistent copy, including committed WAL contents,
was used for profiling. The original imported database was left intact.

| Local operation | Before | After | SQL queries before / after |
| --- | ---: | ---: | ---: |
| Binder/deck gallery | 0.32 s | about 0.08 s | 611 / 10 |
| Detail of a binder with 139 entries | 1.32 s | about 0.12 s | 1,805 / 12 |
| First English catalogue page, 24 cards | 0.78 s | about 0.14 s | 300 / 14 |
| English collections and progress | 1.45 s | about 0.25 s | 5,633 / 15 |

These are local, single-run measurements with source requests disabled and
cached exchange rates. The binder-detail comparison used the same Python
profiler on both versions. Hardware, disk, concurrent sync activity, browser
requests, and external rate/source fetching can change actual server times.
Creating an empty binder itself took about 13 ms; adding a cached card took
about 20 ms. Much of the visible wait came from the refreshes after saving.

## What changed

- Binder/deck/graded galleries filter official collections out before loading
  their entries. The old gallery loaded 1,378 entries to display one binder.
- Binder details preload cards, variants, and sets in batches, and each request
  reuses its own price calculations, including missing quotes/timestamps.
  A new request still sees newly synced prices and changed fallback settings.
- Card pickers load inclusion status only for cards on the current page.
- Enabled-language queries skip pin scans. Disabled languages still retain their
  pinned cards and sets under the existing visibility rules.
- The computed set ID in the release-order join retains SQLite TEXT affinity,
  allowing the join to look up both set and language together. Release order,
  collector-number tie breaking, and duplicate-set handling remain intact.
- The set selector requests metadata with `include_checklist=false`, so choosing
  a set does not recalculate collection values and progress.
- The variant window closes after a confirmed save, before background refreshes
  finish. A newly saved list also appears immediately from the server response.
- Startup adds four missing, non-unique lookup indexes: language/set,
  language/source-card ID, English counterpart matching, and set/language.
  It does not recreate tables, renumber rows, delete data, or change schema
  version 1. Existing backup files remain compatible.

## Apply on the Docker host

### November 27 collection-search investigation

The refreshed snapshot has 19,771 English checklist entries in 64 tracked
Collections, versus 116 Japanese entries in two Collections. English searches
previously loaded all of those entries and their full card/variant metadata,
then calculated every missing-card value before filtering the search results.
The profiled English request loaded approximately 50,000 ORM objects even when
the search returned one set. Japanese had much less checklist work.

The Collection gallery now requests `include_missing_values=false`. Sets are
filtered by language/search first. SQLite counts the variants, collected
variants, and owned copies; a lightweight identity scan applies hidden-card
exclusions only when hidden entries exist. Only owned variants load card data
for valuation. Hidden owned copies still contribute to inventory and value,
and extra copies still count once toward collection completion. Missing-value
fields are explicitly `null` in this gallery mode, with `valuation_scope=owned`.
The default API response and individual Collection details retain full valuations.

No new summary table or persistent cache is needed: these are live calculations,
so edits, hiding/restoring cards, price updates, currency conversion, and fallback
changes do not require cache invalidation or rebuilding stored totals. Search
waits for 250 ms of typing inactivity and cancels superseded browser requests.

On a consistent local copy, including committed WAL contents, the full English
gallery took about 4.7 seconds, while the lightweight gallery measured about
0.5–1.1 seconds across runs. Stormfront and Stellar Crown searches measured
about 15–20 ms, and Japanese remained fast. Cached exchange-rate data was used;
these measurements exclude network/server hardware differences. All displayed
counts and owned-value quotes matched for the 64 English Collections.

The supplied filesystem has cache manifests for all 102,952 referenced small/large
card images and all 776 referenced set logos/symbols. Repeated real image-endpoint
checks served local blobs without upstream requests. The source URL remains in
the database, but a saved image is read from the persistent disk cache first.
Absent logo URLs use the bundled local fallback. No image redownload is needed
for this performance update.

The Inter font is bundled in the frontend with its OFL license and local CSS.
The page no longer requests Google Fonts, and the production font CSP is
restricted to the application origin. This keeps fonts available offline too.

The November 25 collection follow-up profiled another consistent snapshot with
cached exchange-rate calls substituted, so the measurements isolate local
database/ORM work. Journey Together contains 190 cards and 399 variant entries:

- Guest collection details went from 203 SQL queries to 14 by preparing price
  timestamps in a batch and preloading stored entry relationships.
- Reopening an already complete admin collection went from 32 queries to 19.
  Enrollment checks select only missing/unfrozen card IDs; existing definitions
  and entry rows are not rewritten during a read.
- First-time enrollment inserts checklist entries in one batch, rather than one
  INSERT per variant, and no longer flushes once per card.
- The collection gallery remained bounded at 17 queries. No new database split
  or index/schema change was needed for these fixes.
- Quantity changes render locally and combine after a 1.5-second idle delay.
  Successful saves update the cached entry, then refresh dependent data once the
  pending batch is finished. The buttons do not wait for those refreshes.
- Collection detail and gallery data stay fresh in the browser cache for 30
  seconds; explicit mutations still invalidate that data immediately, and the
  guest/gallery polling intervals remain unchanged.

Availability adds one cached Trade Binder setting lookup per request,
plus a batched source query for up to 500 displayed card IDs at a time. It checks
all owned Trade Binder copies, Collection duplicates, and ordinary Binder surplus.
Binder target overrides join existing user settings in the same query. Public
Collection source visibility is checked in a batch only when needed.
It reuses already-loaded destination entries and
does not fetch remote data or look up each displayed card separately. The
measurements above predate this feature. Existing bounded-query regression
checks still cover galleries, collection enrollment, details, and card pickers.

From the directory containing the root Compose file, rebuild and restart:

```sh
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

The updated app adds missing indexes at startup. The SQL-only part does not
replace the request optimizations, so upgrading the application image matters.

For a separate inspection after rebuilding:

```sh
docker compose exec app python -m scripts.optimize_database
```

To refresh planner statistics and explicitly apply any remaining indexes with a
validated backup first:

```sh
docker compose exec app python -m scripts.optimize_database --apply
```

The command prints the actual database path, missing/created indexes, integrity
result, and backup path. It resolves an existing legacy database filename using
the same rules as the app. Backups are saved under `/app/backups`, mounted to
the deployment's `backups` directory; `--backup-dir` can select another location.
An incompatible schema or failed backup validation stops the command before
index changes. Repeating it is safe; existing indexes are retained. No catalogue
download, ownership reset, image replacement, or database re-import is needed.

The tool uses SQLite's backup API rather than copying just an active main file.
Keep the current database and data mounts. These commands do not install or
switch to a database from the local profiling copies.

## Why not one database per language yet?

It is possible with an application/storage migration, but it is not a file-rename
operation. Binders can mix languages, and ownership refers to shared card/variant
IDs. Pricing fallback, preferred Pokédex cards, corrections, imports, backups,
and sync also use those relationships.

SQLite [does not support foreign keys across schema boundaries](https://sqlite.org/foreignkeys.html#limits_and_unsupported_features).
With [WAL](https://sqlite.org/wal.html), changes spanning attached files are
atomic within each individual file rather than across the whole set. A split
would therefore need a new cross-file reference and recovery design. It would
not remove the repeated valuation and loading work found here, and would not
make the upstream scraper respond faster.

The current database is about 140 MiB and has no free pages waiting for a VACUUM.
Routine compaction is not the fix for these delays. The maintenance tool uses
bounded [PRAGMA optimize](https://sqlite.org/lang_analyze.html) work to refresh
planner information without rebuilding or deleting catalogue data.


## November 28 repeatable view benchmarks

The latest imported snapshot contains 51,476 cards. The benchmark creates a
consistent SQLite copy, including committed WAL data, and never changes the
original. These three-run results use the saved real FX table with HTTP access
disabled, isolating application/SQL reads from network and browser latency.

| View | Median | Slowest of 3 |
| --- | ---: | ---: |
| English collection gallery | 0.5403 s | 0.6063 s |
| English set search | 0.0183 s | 0.0188 s |
| Japanese collection gallery | 0.0366 s | 0.0370 s |
| First English card-search page (48 cards) | 0.1587 s | 0.1820 s |
| English Pok?dex | 0.6207 s | 0.7200 s |
| Pok?dex species detail | 0.6197 s | 0.7570 s |
| Largest tracked collection detail | 0.3989 s | 0.4121 s |
| Binder detail | 0.0903 s | 0.0909 s |

Re-run against the actual database path inside the container:

```sh
docker compose exec app python scripts/benchmark_card_views.py --database /app/db/pokecollector.sqlite3 --repeats 3 --max-seconds 1
```

The command prints each timing and query count, returning a nonzero exit status
if any measured run exceeds the threshold. Adjust the filename if the deployment
uses another database name. Disk contention during sync, source/FX fetching,
response transfer, JSON encoding and browser rendering can add time; this is not
an end-to-end latency guarantee.

`tests/test_bulk_card_actions.py` also checks an empty catalogue, a synthetic
20,000-card catalogue, and hiding 1,000 selected variants. Each measured local
operation has a one-second limit. Bounded-query assertions catch regressions
independently of hardware speed. Bulk hide uses a batched settings insert;
selection-to-cart resolves identities without doing price/FX work. Bulk edits
save once and refresh dependent queries once.

Card images, enlarged previews, card detail text, collection refreshes and bulk
mutations now show theme-aware spinning loaders while pending. Existing local
image routes and cache behavior are preserved; these changes do not download the
image catalogue again. No extra completion-summary table is needed for the
measured view paths.

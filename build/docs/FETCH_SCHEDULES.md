# Background fetching schedules

Open **Settings → Schedules** to control each source independently. Every row
has an **Automatic** switch, an amount, **Hours / Days**, **Save**, and **Run now**.
Choose 1–24 hours or 1–30 days. Existing minute-based price/metadata intervals
remain available so upgrading does not silently change them. Unit choices are
saved too: 24 hours stays displayed as 24 hours if that is what you choose.

| Source | Initial interval | Automatic by default |
| --- | --- | --- |
| Catalogue sync | Existing full-sync interval; otherwise 5 days | On |
| New and upcoming sets | 24 hours | On |
| Regular TCGCollector prices | Existing price interval; otherwise 30 minutes | On |
| PriceCharting RAW matching and prices | 24 hours | On |
| PriceCharting graded guides and existing matched RAW guides | Existing price interval initially, then independently configurable | On |
| Missing card details / Pokédex data | Existing 2-minute check | On |
| Card images on disk | 24 hours | On |
| Missing reverse-holo images | 7 days | Off |

Deadlines are persisted in Settings. Restarting preserves the next run; overdue
source jobs queue once after startup. Saving reschedules only the changed source
from the save time. The row shows its next run in your browser's local time.
Upgrading recovers price deadlines from the latest successful fetch when possible. An empty
installation still starts its initial catalogue import when an admin is ready.

**Run now** queues that source immediately without resetting its future timer,
including when Automatic is off.

Each source also shows its current manual and automatic jobs, including running
progress, queued work, source cooldowns and retry times, and stopping status.
**Cancel job** removes queued/waiting work immediately or requests that a running
job stop after the current request completes. Completed updates are kept; the
saved automatic schedule is unchanged. Disable **Automatic** and save if future
automatic runs should stop too. Status refreshes every three seconds while jobs
are pending and every fifteen seconds when idle, while this tab is open.
Requests still share the persistent queue,
deduplicate equivalent pending jobs, and respect provider cooldowns. A queued job
may therefore wait behind existing work or an upstream retry deadline. Disabling
automatic fetching cancels that source's pending automatic work and asks an
active automatic job to stop after its current request; manual jobs remain.

## Limiting external requests

- Discovery checks catalogue data without triggering a regular-price run. Its
  first automatic run is after the configured interval, including the new
  24-hour default, rather than two minutes after each restart.
- Scheduled catalogue sync, regular prices, and graded guides use independent
  timers. Regular price completion does not start an extra scheduled graded run.
- Empty metadata passes do not start full-catalogue image checks. New/changed
  image links can enqueue just the affected cards while automatic image fetching
  is enabled. A very large initial import uses a scoped walk instead.
- After its first completed inventory pass, the image timer checks new/changed
  cards and retries unavailable cards instead of reopening every cached file.
  Manual full inventory and Refetch & replace remain available. Clearing the
  image cache resets this checkpoint. Existing
  uploaded/confirmed images are kept. Scheduled reverse-holo work is opt-in and
  only looks for missing verified variants; uncertain matches still need review.
- Missing card details, images, or graded guides may also load when requested.
  Existing per-card retry rules, guide caching, and provider pauses still apply.

The original **Sync** button remains an explicit combined action: catalogue,
local images, regular prices, graded follow-up, and eligible missing metadata.
Explicit refetch/replace controls remain in **Data & Sync** and **Card images**.

## Local recovery and cleanup

These internal checks do not initiate a full catalogue crawl and do not replace
the data-source intervals above:

| Internal task | Frequency | Behavior |
| --- | --- | --- |
| Sync queue recovery | Every 5 minutes; once 5 seconds after startup | Resume interrupted/ready work and repair stale running history. Idle queues and queues waiting for a provider/image cooldown do not start a worker or rewrite queue state unless interrupted state/history needs repair. |
| Scanner queue recovery | Every 5 minutes while enabled | Paused while **Enable AI scanner** is off. Enabling resumes the recovery timer promptly. |
| Background cleanup | Hourly | Remove expired guest-cart links, expired scans, orphaned uploads, and inactive provider quota records. Runs independently of the scanner switch. |

Manual **Sync**, **Run now**, and scan uploads still start work immediately;
they do not wait for recovery polling. A deferred job that becomes ready may
wait up to five additional minutes for recovery. Existing provider cooldowns,
saved source intervals, initial-import behavior, and expiry times are preserved.

Successful internal scheduler start/completion messages are hidden from normal
logs. Debug mode retains them; warnings/errors and ordinary data-source job
messages remain visible. Docker's HTTP health checks still run every 30 seconds;
those requests check this app locally and do not scrape card websites.

Currency rates retain their one-hour on-demand cache, and Pokémon artwork is
downloaded on demand if missing. The redundant startup metadata repair timer
has been removed; the configured metadata job handles that work.

## Existing databases and API compatibility

Configuration uses `fetch_schedules_v1` in the existing `settings` table. There
are no schema, card-ID, ownership, or image migrations. The legacy full-sync and
price settings/API remain synchronized with the corresponding new rows. The old
"check upcoming sets" switch now controls discovery only, independently of full
catalogue sync. The existing missing-data switch stays synchronized with the
metadata schedule.

Admin API: `GET /api/sync/schedules`, `PUT /api/sync/schedules/{source}` with
`unit`, `amount`, and `enabled`, and `POST /api/sync/schedules/{source}/run`.
Saved schedules are included in ordinary full database backups.


## Price freshness

A timer dispatch is not proof of a successful upstream fetch. Each schedule shows
its last automatic check separately from the price graph's last successful fetch,
last attempt, latest recorded observation, and overdue warning. History adds only
real observations. The copy inspected on 30 November had its last successful
regular-price sync and latest daily observations on 22 November; container
restarts previously reset the 24-hour countdown. Source timers now retain their
deadlines and allow delayed/coalesced execution without losing a daily run to a
one-second misfire grace window. Graded daily refreshes also avoid skipping guides
that finished just after the previous timer's cache boundary.

The **PriceCharting graded guides** row also refreshes already matched RAW guides used by
the shared source preference. It directly fetches known products and skips
unmatched RAW variants, so this does not start a full PriceCharting catalogue
search. TCGCollector batch updates keep their independent regular-price timer.


## Initial PriceCharting RAW matching

**Settings > Pricing > Match & refresh RAW prices** starts matching and updating
RAW prices even when no previous PriceCharting match exists. Choose one English
or Japanese collection or all enabled English/Japanese collections. Set URLs can
be corrected under **Match an entire set**; saving now also queues that set's RAW
refresh, including when the collection contains no graded cards.

**Settings > Schedules > PriceCharting RAW prices** has its own automatic switch,
24-hour default, interval controls and **Run now**. This is independent of the
TCGCollector and full graded-guide schedules. The new timer waits for its first
daily deadline; use either manual button for the initial import immediately.
Jobs expose progress and cancellation on both screens and in Data & Sync.

Manual **Sync** and regular-price refreshes also queue a PriceCharting RAW job
after the TCGCollector batches finish. A collection or language scope is retained
through both phases. Scheduled TCGCollector runs do not trigger this follow-up;
automatic RAW refreshes use their own timer above.

The RAW job reads set listings in bulk, reuses each set index across resumable
96-card slices, and does not open individual grade guides. It creates only
unambiguous exact card/number/language/finish matches. Manual prices, explicit
product links, grade values and images are retained. Previously verified prices
remain available on source failures. Other languages and unmatched variants keep
the existing source/language fallback. Provider pauses apply to RAW, graded and
artwork jobs together while TCGCollector jobs can continue.

API: authenticated `POST /api/sync/jobs` with
`{"kind":"pricecharting_raw","set_id":"your_collection_id"}` for one collection,
or omit `set_id` for the enabled catalogue. The scheduled **Run now** endpoint is
`POST /api/sync/schedules/pricecharting_raw/run`. Queue/cursors, daily deadlines
and the latest completed RAW refresh summary use existing Settings records.

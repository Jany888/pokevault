# Reverse holo images and manual review

As administrator, open **Settings → Card images → Reverse holo images & review**.

The main **Sync** button now queues PriceCharting reverse holo image replacement
after updating the catalogue. It visits all collections in enabled card languages,
refreshes source indexes and existing automatic reverse holo images, and keeps
the Sync indicator busy until image work finishes. Progress and cancellation are
shown in Settings. Confirmed matching, printed-count cutoffs, manual-upload
protection, and dismissed review entries still apply; uncertain cases keep their
current image and enter review. Price-only and scheduled discovery jobs do not
start this image refresh.

For a single collection or optional companion images:

1. Select **All collections** or one Collection. The cutoff is derived
   automatically from the printed set size or confirmed standard/reverse pairs.
   Delta Reign uses **103**; EX Dragon Frontiers uses **101**. Secret/full-art
   cards are excluded before source matching.
2. Check the suggested **PriceCharting set URL**. It must identify the actual
   expansion, rather than a calendar, prize-pack collection, or another language.
3. Leave the companion-image option off to download only reverse holos. Enable
   **Also try confirmed normal, non-holo, and holo companion images** to try those
   finishes as well, on the same eligible cards.
4. Click **Download variant images**. Progress and cancellation use the shared
   **Download progress & controls** queue above the image controls. Work yields
   after eight variants so other queued jobs can run.

The **Download variant images** button skips existing downloads,
manual uploads, and dismissed entries. Routine price syncs do not fetch variant images.
**Refresh the source index and previously downloaded images** retries the source
and replaces automatic images only. Each queued job keeps its chosen set mapping
and cutoff even if another job is queued with different settings.

## Which cards qualify

- The catalogue must confirm both a standard printing (normal/non-holo or holo)
  and a reverse printing. Custom or invented variants do not establish eligibility.
- Numeric card numbers above the main-set count are excluded. Full-art, secret,
  illustration, ultra, hyper, shiny, and gold-star rarities are also excluded.
- Downloads currently verify **English** printings. Other languages, unknown
  printed counts, special numbering, and special reverse patterns need review.
- EX-series **Expansion Stamp Holo** is recognized as the stamped reverse holo.
  Poké Ball, Master Ball, first-edition reverse, energy-pattern reverse, and other
  special finishes are sent to review rather than guessed.
- The set, normalized name, number, and finish must identify one source product.
  A plain source title is accepted for a normal/holo companion only when the
  catalogue confirms exactly one standard finish. Reused standard/reverse scans,
  duplicate candidates, missing matches, and uncertain image dimensions are
  rejected. Holiday and Prize Pack stamps are not treated as reverse holos.

Only an exact match triggers an image request. A failed image validation retains
the existing artwork and adds a review entry. Image downloads are bounded and
re-encoded through the same normalizer as uploaded corrections.

## Review and corrections

Use **Search image review** to find cards by name, number, language, collection
name/code, or variant. Case and accents are ignored; multiple words narrow the
match. Search covers the entire review queue before pagination and combines
with the status and collection filters. Results show the collection name as well
as the card and finish. Changing or clearing the query returns to page one, and
status counts reflect the active search/collection. No database migration is needed.

**Image review** lists the exact card and variant, current image, reason, and
source link when known. Click the image to enlarge it. Filter by Collection or
status: Needs review, Downloaded, Uploaded, Dismissed, or All statuses.

- **Upload my image** opens the existing correction editor for that exact variant.
  Corrections are used wherever that variant appears, including checklists,
  variant selection, enlarged images, and proxy generation.
- **Add card to review** lets you search the catalogue and choose a specific
  variant manually, including special finishes excluded from automation.
- **Dismiss** keeps the current image and excludes the entry from future jobs.
  **Reopen review** makes it eligible again; run the collection's image job to retry.
- **Remove downloaded image** removes only the automatic correction and dismisses
  that entry. Uploaded images remain protected. Reopen the entry to retry later.
- Upload priority is: variant upload, default card upload, automatic variant image,
  original catalogue image. Removing an upload restores the next available image.

## Provider availability

The scraper reads PriceCharting's public set grid and follows its pagination;
the initial page alone contains at most 150 products. It does not scrape prices
or other sellers' listing photos. It uses the product's main card image only.

PriceCharting pages use a Chrome-profile `curl_cffi` client. On a Cloudflare
challenge the client makes one bounded request through the FlareSolverr browser
helper included in the root Compose file. Successful responses retain the
original card/set identity checks; only verified guides or images are stored.
Clearance cookies and the matching browser User-Agent are reused in memory for
up to 15 minutes, without changing the database or retaining a browser session.
The helper also handles browser-wrapped JSON for catalogue pagination.

If browser verification fails, Cloudflare and HTTP 403 pause automatic requests
for an hour. HTTP 429 waits
at least five minutes; HTTP 503 waits at least one minute. A longer server
`Retry-After` delay takes precedence. Image and price requests share this pause.
The app uses a previously cached verified index if available; otherwise the
durable job waits at its current collection/card and resumes after the delay.
Provider blocks do not add unmatched-image reviews or change existing images.
Other sync sources continue while PriceCharting waits. Pending jobs and their
retry times survive restarts. Missing or ambiguous image matches still enter review.

**Settings → Pricing** shows active provider blocks, and **Fetch Logs** records
whether a response was a Cloudflare challenge, an access denial, a rate limit,
or a temporary outage. Logs retain diagnostic IDs without response HTML,
credentials, or URL query parameters. Settings also shows whether the browser
helper is configured and the last attempt's result/time. A browser helper is
not guaranteed to solve every challenge; unresolved blocks retain the normal
cooldown rather than looping or substituting a different card.
Starter indexes for [EX Dragon Frontiers](https://www.pricecharting.com/console/pokemon-dragon-frontiers)
and [Delta Reign](https://www.pricecharting.com/console/pokemon-delta-reign) were
checked on 2026-11-20. Availability and image quality depend on the source; a
missing match is an expected review case, not permission to substitute another set.

## Database and migration

Image review includes an independent **Image review language** dropdown. It
filters review rows, counts and pagination by the card's language, and combines
with status, collection and text search. Changing language returns to page one
and clears an incompatible collection selection. Downloaded languages remain
reviewable even when hidden by the separate display-language setting.

The **Regex** toggle beside **Search image review** enables regular expressions
only in this review queue. Normal literal search remains the default. Patterns
are case-insensitive by default and match each card name, set name/code, card
number/ID, language or variant separately. For example, `bulbasaur|ninetales`
matches either Pokémon; `^Reverse Holo$` matches that complete variant name.
Enter the pattern without `/` delimiters. Language, collection and status
filters still apply, and counts/pagination include all matching records.
Invalid or overly expensive patterns show an error without changing review
data. Clearing the search keeps the chosen mode; toggling it resets to page one.
Image history and every other app search continue using literal text.

Saving an uploaded correction through any card image editor marks the affected
review as **Uploaded**, clearing it from **Needs review**. This is handled by the
shared upload service, not just the Settings screen. Default-card replacements
resolve affected variants, while an exact-variant replacement leaves other
variants and languages unchanged. Image history retains the previous correction
and review state for undo. Restoring the original URL confirms that image and
also clears its pending review.

No tables, columns, schema versions, or ownership data change. Automatic images
use their own namespace in the existing `image_cache` table. Source information,
per-set mapping, progress, and reviews use existing `settings` records. Uploads
remain separate and are never overwritten by the downloader.

Use a **full SQLite backup** or migrate the persistent database as described in
[Deployment](DEPLOYMENT.md). It includes automatic images, manual uploads, and
review state. A collection-only JSON/CSV export does not carry image bytes.
Existing databases can be reused without rebuilding or resetting them. Rebuild
the application image to install the changed source using the existing
[build instructions](../README.md).

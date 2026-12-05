# Frontend Reference

React 18 SPA built with Vite. Source lives under `frontend/src/`.

## Design review and reuse

Use the standalone [UI design reference](design-reference.html) for admin/guest
design review, combined card/ownership states, working offline variant/detail
windows and real Home/Binders/Decks/Custom Entries/Settings page demos. Controls
and forms operate on a disposable in-memory dataset. All selectable styles and
stable IDs link to source; the full JSX index
is optional advanced lookup. Read [the catalog guide](DESIGN_REFERENCE.md) for regeneration
and fidelity limits. New UI work follows the
[design-reference skill](../../.github/skills/design-reference/SKILL.md) and reuses
the mapped shared components rather than copying static preview markup.

## Browser Support

The frontend uses Tailwind CSS v4, which requires Safari 16.4+, Chrome 111+, or Firefox 128+. Older browser versions are not supported by this frontend build.

## Route Table

Routes are defined in `frontend/src/App.jsx`.

Home and the read-only Collection are available to guests. All other app pages
require the sole administrator's session. Unrecognized and removed social/public
profile routes return to Home. The development gallery also requires admin login.

| Route | Component File | Notes |
| --- | --- | --- |
| `/login` | `pages/Login.jsx` | Explicit administrator login |
| `/` | `components/checklists/ChecklistHome.jsx` | Owned-value Home; guest Collection summary or admin portal |
| `/dashboard` | `pages/Dashboard.jsx` | Portfolio summary |
| `/search` | `components/checklists/CataloguePicker.jsx` | Database card search, scanner entry, and missing-variant bulk add |
| `/scans` | `pages/ScanQueue.jsx` | Persistent scan inbox |
| `/scans/:jobId` | `pages/ScanQueue.jsx` | Review one queued scan job |
| `/collection` | `components/checklists/CollectionsOverview.jsx` | Official set browser for admin and guests |
| `/collection/:setId` | `components/checklists/ChecklistPage.jsx` | Official per-variant checklist; guests are read-only |
| `/pokedex` | `pages/Pokedex.jsx` | Grouped or exact-form National Pokédex completion overview |
| `/pokedex/:dexId` | `pages/PokedexSpecies.jsx` | Species/form detail, related forms, and exact matching card printings |
| `/sets` | redirect | Opens `/collection` |
| `/sets/:setId` | redirect | Opens `/collection/:setId` |
| `/wishlist` | `pages/Wishlist.jsx` | Wishlist and alerts |
| `/binders` | `components/checklists/ChecklistManager.jsx` | One custom Binder type |
| `/binders/:binderId` | `components/checklists/ChecklistPage.jsx` | Independent Binder quantities and ownership |
| `/decks` | `components/checklists/ChecklistManager.jsx` | One Deck type |
| `/decks/inventory` | redirect | Opens `/decks` |
| `/decks/compare` | redirect | Opens `/decks`; old comparison flow is not active |
| `/decks/:deckId` | `components/checklists/ChecklistPage.jsx` | Per-variant required/owned Deck quantities |
| `/custom-entries` | `components/checklists/ChecklistManager.jsx` | Custom variant definitions, usage counts, and manual prices |
| `/decks/:deckId/build` | redirect | Legacy Deck Builder redirect |
| `/analytics` | `pages/Analytics.jsx` | Analytics tabs |
| `/products` | `pages/Products.jsx` | Sealed products; `?productId=<id>` opens that product's cards panel |
| `/trades` | `pages/Trades.jsx` | Trade journal and valuation |
| `/settings` | `pages/Settings.jsx` | App settings and admin tools |
| `/fetch-logs` | `pages/FetchLogs.jsx` | Admin-only filtered fetch diagnostics, download, and clear |
| `/migration` | `pages/CardMigration.jsx` | Custom card migration queue |
| `/__card-system` | `components/card-system/CardSystemGallery.jsx` | Development-only live shared component gallery; requires admin login |

The administrator's currency and SLSP table choice apply to both administrator
and guest prices. `/api/settings/public-pricing` exposes only those shared
preferences and the primary price setting. Other settings remain protected.
Catalogue quotes contain native converted amounts plus both bank values;
`PriceValue` formats them without another conversion and shows details on hover,
focus, or tap. Original Cardmarket/manual amounts remain EUR and TCGplayer quotes
remain USD in storage. Saved bank rates are available during refresh failures.
See [pricing and cached rates](CARD_LISTS.md#home-pricing).

## Auth Flow

### `AuthContext`

Defined in `frontend/src/contexts/AuthContext.jsx`.

Responsibilities:

- Fetches `/api/auth/mode` on startup
- Without a token, resolves a guest session and stays on Home
- With a token, restores only a verified administrator session
- Never requests an automatic administrator or falls back to one
- Exposes:
  - `user`
  - `loading`
  - `multiUser`
  - `loginUser(token, userData)`
  - `updateCurrentUser(updates)`
  - `logout()`

Security-related behavior:

- `logout()` removes token and user from local storage
- Logout returns to Home with a full reload to clear cached private React Query data
- Axios also clears auth state on `401`
- Legacy `multiUser`/mode flags are compatibility fields for enforced login, not selectable account modes

### Login and Password Change

- `pages/Login.jsx` is the explicit admin login screen; no registration or account switcher is offered
- `App.jsx` defines an inline `ForcePasswordChangeScreen`
- If `user.must_change_password` is true, normal app routes are blocked until `/api/auth/me/force-password` succeeds

## Settings & Localization

### `SettingsContext`

Defined in `frontend/src/contexts/SettingsContext.jsx`.

Provides:

- `settings`
- `updateSettings(updates)`
- `t(path)`
- `language`
- `priceDisplay`
- `pricePrimary`
- `pricePrimaryField`
- `currency`
- `currencySymbol`
- `exchangeRate`
- `formatPrice(eurAmount)`
- `formatUsdPrice(usdAmount)`

Notes:

- Interface text lives only in `frontend/src/i18n/locales/en.json`, imported by `en.js`.
- The website is always English, including scanner labels and messages. Stored non-English preferences are ignored and settings responses/writes normalize to `en`.
- `npm run check:translations` validates English JSON, placeholders and literal UI keys, and rejects other interface catalogs. See [Interface and card languages](TRANSLATING.md).
- Card-language support is separate and remains multilingual, including Japanese, both Chinese variants, Korean, and Indonesian. Keep TCGdex language helpers, scanner recognition, catalog language selection, and card-language filters intact.
- Fresh card synchronization defaults to `en` only. Settings > Data & Sync exposes explicit card-language checkboxes and Download Selected Card Languages; both download and normal full-sync actions await saving the selected languages before triggering synchronization. Existing saved selections remain explicit opt-ins.
- Guests do not fetch or update private settings. Their card dialog is read-only and does not use the normal inventory-management modal.
- EUR and USD conversions use the backend SLSP buy/sell cache, including cached-rate timestamps when a refresh fails

Card displays share `components/CardPrice.jsx` and `components/PriceValue.jsx`.
Server `price_quote` amounts are already in the selected currency; `eur_quote`
is shown beside them whenever that currency is not EUR. Each has its own
buy/sell tooltip, usable with hover, keyboard focus or tap. JPY uses SLSP Devízy
rates, including when cash rates are otherwise selected. Grids, compact rows,
dialogs, image previews, scan candidates and preferred Pokédex cards use this
presentation. Missing quotes display a dash. An English fallback shows an
`EN fallback` badge and the source card in its tooltip, and disappears immediately
when `cross_language_price_fallback` is disabled. Guest settings polling includes
this shared switch; price queries include it in their cache keys.

`components/SetReleaseDate.jsx` shows the original set calendar date, including
an explicit unknown label. `utils/releaseDates.js` formats without timezone
shifts and sorts cards by release date, then numeric card number within the same
set. Pokédex defaults to newest-first, supports oldest-first alongside its
existing sorts, and refreshes cards/counts every 30 seconds during imports.
Search and Collections send their selected release order to the API so sorting
happens before pagination; the official checklist remains in ascending number
order. Card payloads expose `set_ref.release_date` / `set_release_date` for the
printing's own language.

`utils/checklistSorting.js` provides URL-backed Binder/Deck overview ordering
(`sort`, default newest creation) and checklist card ordering (`card_sort`, default
newest release for Binders/Decks and ascending number for official Collections).
Overview choices also include name, collected percentage, and owned value. The
list API exposes the existing `created_at` timestamp without a schema change.
Shared detail links retain a supported card order. Analytics shows only three
new-set names until its accessible `… X more` disclosure is expanded.

Checklist details keep ownership in `status=owned|missing` and their card search
in `card_q`; the parent set-search `q` remains independent. Quantities define
status, so partial entries belong to both Owned and Missing. `checklistFilters.js`
shares the status and URL rules, and `ShareChecklistLink.jsx` uses the existing
modal/sheet with clipboard and manual-copy paths. Links derive their origin from
the current browser URL and do not change guest permissions. Variant tiles use
semantic green/red/orange glow colors over theme-specific card backgrounds;
labels and quantities remain available when colors/shadows are overridden.

`components/checklists/CollectionProgress.jsx` displays owned/required copy
progress on list overview tiles and detail headers. It includes partial copies,
leaves zero-requirement lists at 0%, and avoids rounding incomplete lists to
100%. The accessible progress bar exposes both its percentage and copy counts.
Detail filters do not change whole-list progress. Home displays exactly two
ownership counters: `unique_cards` (distinct language-specific printing IDs with
owned copies, across all included lists/variants) and `total_cards` (sum of owned
quantities). The summary applies guest visibility before computing either count.
The previous list-count/owned-copy badges are replaced, and portfolio values remain.

### `useTheme`

Defined in `frontend/src/hooks/useTheme.js`.

- Stores the selected theme in `localStorage`
- Applies theme via `data-theme` on `document.documentElement`
- Available themes:
  - `default`
  - `fire`
  - `water`
  - `grass`
  - `electric`
  - `psychic`
  - `dragon`
  - `dark`
  - `fairy`

## Navigation

### Home / Portal Navigation

- `components/checklists/ChecklistHome.jsx` is the active Home
- The administrator has nine portal tiles; guests have Collections and Admin Login
- Home sums owned Collection and Binder values and shows their separate subtotals in smaller text
- Secondary sections are organized with grouped tabs on individual pages

### `TabNav`

Defined in `frontend/src/components/TabNav.jsx`.

- Reusable horizontal tab bar
- Marks a tab active if the current pathname equals or starts with the tab path
- Used by admin pages such as `Dashboard`, `Collection`, `Wishlist`, `Binders`, `Analytics`, and `Products`

### `Layout` and `AppNav`

- `components/Layout.jsx` wraps Home, guest Collection, and protected admin routes
- `components/AppNav.jsx` shows the page title and either admin Logout or guest Admin Login

## Key Screens

### `pages/Login.jsx`

- Administrator login form with credential autofill and a Home action
- Successful login returns to Home; anonymous visits are never redirected from Home to Login

### `pages/Settings.jsx`

- Administrator-only preferences and operational controls
- The **Account** tab changes the administrator password; there is no Users tab or authentication-mode toggle
- Includes:
  - profile name editing
  - avatar picker
  - theme picker
  - currency and exchange-rate controls; the Price Type selector is hidden while existing saved pricing preferences remain in use
  - owner-photo preference and delete-all owner-photo action with two separate confirmation warnings; cancellation at either step sends no deletion request
  - cross-language price/image fallback preferences and digital-set visibility
  - TCGdex sync-language selection for admins
  - Telegram configuration and guided Gemini/OpenAI-compatible scanner setup
  - administrator-only tested custom scanner models and server setup summary
  - per-user scanner diagnostics consent and explicit stored-data deletion
  - sync controls
  - `SyncManager.jsx`: live queue/phase progress, details/artwork/variant coverage,
    automatic-fetch policies, cancellation, and selective fill/refetch controls
    for a Collection or the entire catalogue; replacement requires a review
  - backup and restore
  - Source & data links for TCGCollector and the original GitHub project, explicitly identifying this installation as a custom fork

### Collection and Card Lists

The active `components/checklists/` screens use `/api/checklists`. Collections
are official sets; Binders and Decks are independent custom lists. Each entry
references a database printing/variant and stores its own required and owned
quantities. There is no dependency on `CollectionItem` allocations.

`VariantPicker.jsx` separates Include from Owned. `CataloguePicker.jsx` offers
card-language and official-set filtering, displays inclusion checkmark/minus
states, and bulk-adds available variants as one missing copy each. Existing
entries are skipped without resetting their quantities or ownership.

`ChecklistPage.jsx` renders each variant as a separate card with a badge and
local quantity controls. `ChecklistManager.jsx` creates one Binder type or one
Deck type and manages explicitly Custom variants. Unknown prices remain visibly
unpriced; user-defined finishes do not become official variants.

Card prices in checklist details, catalogue search, variant selection, and list
overview totals use the shared green `card-price-highlight` treatment. It keeps
currency companions, English fallback markers, and SLSP tooltips intact. The
Binder/Deck/Collection and catalogue grids stretch tiles to equal heights and
retain compact 112px/128px artwork. Variant labels use a single truncated line
with the complete name in a hover title; catalogue summaries likewise collapse
multiple finishes onto one line rather than growing the tile.

Guests use only the public official-Collection GET endpoints. Their screen has
no ownership controls and performs no initialization writes. All management
endpoints require the administrator. The old guest inventory endpoint and old
planned/physical Binder/Deck API registrations are not mounted.

Legacy inventory components and product/trade journals remain separate; they
are not the active Collections/Binder/Deck routes or Home valuation source.
This revision targets a fresh schema and adds no legacy data conversion. See
[CARD_LISTS.md](CARD_LISTS.md) for identity, duplicate, pricing, and access rules.

### Search, Pokédex, products, and trades

The active `CataloguePicker.jsx` searches locally stored cards by name, number,
or ID, filters by card language and official set, and paginates results. Its
variant dialog is also the shared `CardModal` and the scan-review destination.
Existing Pokedex catalog queries remain available for species/form browsing.

`pages/Pokedex.jsx` derives owned/missing species or form entries from collection data and
supports search, generation/region, and status filters. It uses German species
metadata when the app language is German and English metadata otherwise.
`pages/PokedexSpecies.jsx` reuses the card grid for grouped or exact-form printings and related-form navigation.

`pages/Products.jsx` covers sealed/opened product lifecycle, batch entry,
images and Cardmarket links, linked pulls, sales/flat gains, and realized versus
unrealized results. `pages/Trades.jsx` previews values and records editable
incoming/outgoing card and cash changes while keeping the collection in sync.

### Guest Collection routes

The public browsing surface is `/collection` and `/collection/:setId`, backed by
explicit official-set projections. Binders, Decks, Custom Entries, and every
mutation are administrator-only. Public-profile and social route trees are not
mounted. Reverse proxies should allow these intended guest routes without
opening private APIs.

## Card UI

### Shared card system

Feature pages import the public API from `frontend/src/components/card-system`. Its high-level components are `CardDisplay`, `CardRow`, `CardIdentity`, `CardDialog`, `CardLegend`, and `CardStack`.

The system centralizes card structure, borders, image handling, badges, ownership and unavailable states, responsive behavior, and keyboard/touch interactions. Pages supply data, layout, and actions rather than assembling their own card visuals.

Approved `CardDisplay` variants include `grid`, `carousel`, `ranking`, `selectable`, `artwork`, and `compact-artwork`. A development-only component gallery is available at `/__card-system`.

`CardImage` keeps its viewport gate and preserves native `loading="lazy"` after
an image enters that gate. Explicit `loading="eager"` still takes priority. The
shared WebKit viewport fallback, image retry state and cached-view remount
handling remain in place. Public artwork can be served by the bounded proxy
cache described in [BACKEND.md](BACKEND.md#image-caching); private owner photos
are excluded.

See [`CARD_SYSTEM.md`](CARD_SYSTEM.md) for usage, design tokens, review guidance, and the contributor-friendly process for proposing a new shared variant.

`CardItem.jsx`, `UnifiedCard.jsx`, and the low-level state components remain implementation details of this public system and should not be imported by feature pages.

`ImageZoomOverlay.jsx` provides the shared click/touch artwork inspection used
outside scanner comparison. It supports zoom, pan, keyboard close, and preserves
the normal Card Display click contract. Printing-detail badges and the unified
primary-price presentation are supplied through the same shared card state so
feature pages do not invent competing labels.

Basic card-finish styling uses local CSS in `index.css`, selected from saved
variant information by `cardVariantEffect.js`. It needs no additional rendering
service. This visual treatment does not change card artwork, physical variants,
ownership, or checklist permissions. Image inspection displays the selected
catalogue artwork or uploaded correction.

### `pages/CardSearch.jsx`

- Main search UI for locally cached TCGdex cards and matched custom cards
- Supports select mode for search results
- Can select the current page or all matching search results
- Bulk-add sends selected cards to `/api/collection/bulk-add` with default quantity `1`, condition `NM`, no variant, no purchase price, and the card language
- Bulk-add success toast reports added, updated, and failed counts

### Scanner and review inbox

`components/UnifiedCardScanner.jsx` is the capture-only entry point. It supports the native device camera and gallery uploads, a live webcam mode, stages one or more photos, allows per-photo individual recognition overrides, and includes an optional positioning guide beside **Take photos**. Every submission enqueues a persistent job and routes to the same review inbox, including a one-photo scan.

The scanner exposes **Take photos** and **Choose from gallery**. **Take photos** opens a small choice: **Single photo** retains the existing native-camera file input (where the device/browser supports it); **Continuous capture** opens the in-app camera preview. Neither opening this choice nor using Single photo starts a live camera stream. Continuous capture includes the explanation: ‘Keep the camera open and take photos automatically when each card is held steady.’ Cancel returns to staging without discarding photos. If live camera access is unavailable, only Continuous capture is disabled; Single photo and gallery selection remain available.

`components/WebcamCapture.jsx` provides that continuous preview. Choose **Continuous capture**, allow camera access, and hold a card inside the guide. A small grayscale sample of the visible guide checks movement and image detail over a roughly 700 ms hold. Normal capture is more tolerant of handheld jitter: brief wobbles can preserve the hold, but sustained or large movement resets it, and the current frame must be quiet before capturing. Capture uses Normal tolerance and requests the default rear-facing camera automatically, without camera or tolerance selectors. The browser decides which rear lens to provide. The preview height follows the available viewport so the camera and Capture/Done controls fit together; the guide remains larger on tall phones. Motion sensors are not required or enabled for capture. Start scanning stays hidden while capturing, including at the 50-photo limit: press Done first to stop the camera and review the staged batch. This is a capture heuristic, not card detection, and a patterned background or glare can affect it. **Capture** provides a manual fallback. Space/Enter also capture when focus is outside interactive controls; normal button and editable-field keyboard behaviour is preserved.

Each photo retains the full camera frame and joins the local staging batch, up to 50 photos. **Done** stops the camera and returns to the photo grid without discarding the batch. The live preview is not continuously uploaded. **Start scanning** uploads the staged photos through the existing recognition/review queue; a capture does not directly add a card to the collection. Closing, clearing or submitting stops the camera, as does leaving the view. Photos still being encoded after exit or a camera change are discarded. Capture requests do not overlap. Camera interruption and playback failure offer a retry rather than leaving a false live state.

The automatic trigger waits for a scene change after a capture before it can fire again, but this is not identity-based duplicate detection. Prefer manual capture when lighting or movement prevents a reliable automatic capture. Browser permission and a secure context (HTTPS or localhost) are required. An unavailable API or insecure context disables **Continuous capture**; native photo/gallery capture stays available.

`pages/ScanQueue.jsx` and `components/ScanReview.jsx` show job progress, retry countdowns/reasons, sanitized source photos, ranked candidates, failed items, individual retry, dismissal, and collection-add review. The navigation badge counts outstanding items. A confirmed candidate id is sent when resolving an item so opted-in diagnostics can be labelled with human-reviewed ground truth.

Opening a candidate starts a full-screen linked pan/zoom comparison (`CardZoomModal`, `useLinkedZoom` in `components/ScanReview.jsx`): scroll or click to zoom toward the pointer (up to 6x), drag to pan, arrow keys step through the other candidates for that photo while the zoom/pan position is preserved, and Escape backs out of the zoom before closing the modal. Candidate images load progressively (`useCandidateFullImage`): a blurred thumbnail stand-in shows instantly and crossfades to the full-resolution image once decoded, sourced from the backend's candidate-image cache with a CDN fallback. Thumbnails are prefetched as soon as a photo's candidates arrive; the high-resolution image prefetches on hover/touch (`usePrefetchMatchImages`, `prefetchImage`). Accepting a match from the zoom view routes through the same add-to-collection modal used elsewhere — there is no auto-accept — and atomically adds and resolves the scan before automatically opening the next unresolved photo in the job (`openNextReview` in `ScanQueue.jsx`), so a failed request stays on the current review and a batch can be cleared without returning to the list between cards. A candidate whose printed set total contradicts the recognized photo shows a ⚠ badge in the grid. Once an item is resolved it collapses to a compact green-check row (recognized name and number), re-expandable as a read-only review on click, so a long batch stays scannable without allowing the same scan to be added twice.

Rate-limit countdowns distinguish daily quota from ordinary throttling. Queued
photos remain available only while their item needs review and are deleted on
confirmation/dismissal; jobs expire after 14 days. Before an atomic
add-and-resolve request, the frontend retains the source Blob in memory. When
the confirmed card has no catalogue or custom fallback artwork, it then makes a
best-effort upload into the user's private collection-card photo storage.
Failure to retain that optional copy never rolls back the collection add.

The AI/Card Scanner section in `pages/Settings.jsx` shows **Share scanner diagnostics** as an available control only when the server configured writable `SCAN_TRACE_DIR` storage. The toggle is off by default. Turning it off stops future tracing without deleting existing data; the adjacent confirmed delete button removes all stored diagnostics for the current user and remains available through the stable cleanup path when new collection is disabled.

## API Layer

`frontend/src/api/client.js` is the central Axios client.

Notable frontend API bindings include:

- auth mode and force-password endpoints
- social endpoints for leaderboard / compare / achievements
- selective backup download via `downloadBackup(include)`
- Card List/Deck allocation and conversion endpoints
- product lifecycle, linked-card ledger, and trade endpoints
- Pokédex, profile, and anonymous public-profile endpoints
- authenticated collection-card photo and printing-detail-tag endpoints

## Removed / No Longer Documented

- No eBay integration in the current frontend
- No grading UI in the current frontend

Bulk selection starts from **Select cards** in each view header. Selection actions remain sticky on desktop and above navigation on mobile. A blocked collection-removal popup names every affected card and its lists/products. Assignment removal requires its own confirmation; collection deletion requires a separate retry and confirmation. Product sources are shown but never automatically unlinked.

The conflict popup also offers a separately confirmed **Unlink from product** action beside each product source. It calls the documented product DELETE endpoint with the displayed collection-entry ID and active quantity as preconditions. Failed/history-protected links remain visible; unlinking never deletes ownership or records a sale. Collection removal still needs a separate retry and confirmation.

**Unlink listed products** submits every displayed product-link snapshot in one atomic bulk API call, rather than looping individual requests. A failed bulk call keeps every displayed blocker and does not report a partial success. A separate collection-removal retry is still required. API business failures provide structured blocker codes and follow-up resolution payloads; unavailable entries are not silently dropped from a requested deletion.

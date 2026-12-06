# Offline UI design reference

Open [design-reference.html](design-reference.html) directly in a modern browser.
It is a self-contained HTML page: source-compiled CSS, local Inter fonts, demo
artwork and catalog data are embedded. No server, login, CDN or app API is needed.
The file is intentionally larger than an ordinary docs page because it contains
the full JSX source-element inventory, not just selected screenshots.

## Review an exact design

- Choose **Admin view** or **Guest view** and one of the source-defined styles.
- **Combined designs:** the default review surface, with complete cards, ownership
  states, availability, windows and page compositions rather than isolated tags.
- **Card states:** compare red missing, orange partly-owned and green owned
  checklist cards, available copies elsewhere, disabled cards and fallback frames.
- **Card windows:** use Open window to review the actual React variant picker
  (admin only), Add Cards catalogue or card details (admin/guest-specific
  components), with demo data.
- `DS-SCANNER-QUICK` opens the actual scanner and Quick/Batch mode selector.
  Quick Scan uses a generated virtual-camera stream, never physical hardware;
  Capture opens a one-card result and Continue scanning resumes the same stream.
  `DS-SCANNER-BATCH` opens the real queue with demo photos, results and per-item
  Retake photo. Selecting a file simulates a fresh search in memory only.
  Both are administrator-only. Contact fields start empty/hidden in the demo.
- **Pages & flows:** real Home/portfolio, Binders, Decks, Custom Entries, Settings
  and binder-detail renders. Home uses its complete source-defined tile list.
  Navigate within a preview or use Open page demo for a larger canvas.
- **Basic elements:** individual buttons, inputs, badges and other building blocks.
- **Modules & views:** every non-test JSX module, guest-visibility tag, route hints
  and static layout sample. Includes nested/shared and legacy/unrouted modules.
- **Advanced source index / raw JSX elements:** every JSX tag/component invocation,
  kept out of the main review flow but still searchable by ID,
  label, tag, owner function, source path or source excerpt. Pagination keeps the
  page responsive. Browse elements from a module to scope the search.
- **Colors & styles:** root CSS custom properties with token IDs/resolved values.
- Inspect an ID for source location/excerpt and Copy ID / Copy direct link /
  Copy agent reference. `/` focuses search; Escape closes the inspector.
  Copied page references include the current demo route. The inspector remains
  a source reference; use the main canvas or Open page demo for interactions.
- Sidebar navigation and role/style controls stay attached while the page scrolls.
  On mobile, both become fixed bars at the top; content starts below them.
- Admin/guest switches update the same example in place: the selected section,
  filter/page, document position, interactive state, demo route and nested scroll
  are preserved. Comparison canvases reserve space for both layouts. Admin-only
  examples show a same-space guest absence state instead of collapsing or moving
  other cards. The larger page preview has its own role controls too.

Useful combined references: `DS-CARD-OWNERSHIP-STATES`, `DS-CARD-AVAILABILITY`,
`DS-CARD-UNAVAILABLE`, `DS-WINDOW-CARD-DETAILS`, `DS-WINDOW-VARIANT-PICKER` and
`DS-CARD-FALLBACK-STATES`. Availability in another binder does not imply ownership
in the current list. Red/green checklist borders must not be confused with the
data/price/artwork fallback frame colors.

Example request: "Adjust `DS-BTN-OWNERSHIP` in guest view, water style: keep the
disabled state readable on mobile. Reuse its shared source component."

Direct links retain role and style, for example
[home in guest/water](design-reference.html?role=guest&theme=water#DS-VIEW-HOME).

## IDs and agent lookup

`DS-*` identifies curated references, `SRC-*` a module, `EL-*` an individual JSX
source element and `TOKEN-*` a root CSS variable. The
[JSON index](design-reference.index.json) maps them to source paths, line hints,
owner/condition metadata, routes and source hashes. Preview markup stays in the
HTML; the index is for searching/review, not an API or production bundle.

The [ID registry](../../.github/design-reference/ids.json) is append-only.
IDs are not line numbers: exact markup and semantic matching preserve ordinary
references across line shifts/style edits. Deleted IDs remain inactive. File
moves, renamed labels and ambiguous repeated nodes may require a reviewed remap;
do not repurpose an existing ID for a different design. Curated IDs are explicit.

Agents must use the [design-reference skill](../../.github/skills/design-reference/SKILL.md)
before UI implementation and include the selected IDs in plans/PR notes. Import
the real shared component; generated markup is not an implementation template.

## Fidelity and role limitations

- **Component snapshot:** the actual shared React component rendered to static
  HTML with demo props/context. Static fallbacks are labeled; the interactive
  examples additionally mount their real controls with local state. Counters,
  selection/ownership buttons, checkboxes, tabs, selectors, tooltips and sample
  form actions respond without changing application data.
- **CSS fixture:** a small example of the project's compiled shared classes.
- **Composed example:** a representative arrangement using current primitives and
  classes, not an exact screenshot of a full running page.
- **Extracted source markup:** inert HTML from JSX, with dynamic data and unresolved
  custom components marked as slots. Canvas positioning is constrained so an
  extracted overlay cannot cover the reference interface. Some expressions,
  loops, data states and style combinations require the real component to render.
- Role hints come from current route guards and statically recognizable auth
  expressions; they cannot prove permissions or data-dependent visibility.
  Legacy/unrouted modules remain indexed intentionally and are labeled as such.

The source-derived module tags distinguish **Admin only · not visible to guests**,
**Admin & guest**, **Guest visibility depends on settings**, and **No active route
detected**. Admin/guest reachability follows the route guards and transitive local
imports; it is deliberately not inferred from a clean worktree or component name.
These are source review hints, not a replacement for authorization tests.

**Working offline pages/windows** use an inline React bundle that imports the
real page components, `VariantPicker`, `CataloguePicker`, `PublicCardDetails` and
their existing Modal/Sheet controls. Real React Query calls a demo-only API module
with an in-memory list/card/custom-variant/settings dataset. Creating a Binder or
Deck, publishing a Binder, adding a card, editing quantities, saving a custom
variant or changing a supported setting updates this dataset and its views.
Guest details do not expose admin ownership/variant-management actions.

All demo data and browser preferences are volatile and reset on reload; Reset
demo data restores the example dataset without changing the selected review
style. Source image URLs are replaced with embedded local artwork in the demo
bundle, and camera/download/print/export/external operations are blocked or
simulated. No real credentials, authentication, settings or databases are used.
The bundle scopes the list page's fixed form IDs per instance so simultaneous
Binder/Deck examples keep valid labels; production source is not modified.

Implemented demo routes cover Home, Binders, Decks, Custom Entries, Settings,
collection browsing/details, graded-list browsing and card search. Other Home
tiles still navigate but show an explicit unsupported-demo-route message rather
than pretending to render a page. Curated page IDs remain stable as coverage grows.

No live collection data, tokens, cookies, database files or remote artwork are
included. A content-security policy blocks network requests and form submissions.
For live card behavior, use the existing development-only `/__card-system`
gallery and [browser tests](FRONTEND.md); do not change production auth to view it.

## Regeneration and checks

From [the frontend directory](../frontend/), after installing locked dependencies:

```sh
npm run design:generate
npm run design:check
npm run test:design
```

Or run the generator/checker from the repository root:

```sh
node build/frontend/scripts/generate-design-reference.mjs
node build/frontend/scripts/generate-design-reference.mjs --check
```

The generator uses the existing Rolldown parser/bundler and Tailwind compiler from
the locked frontend toolchain; it does not add a new dependency. It scans only
frontend source/tooling, never runtime storage. Source fingerprints make `--check`
fail when the generated HTML, index or ID registry is stale. No timestamps are
embedded, so unchanged inputs produce identical output. Generation uses only the
ignored frontend `.cache/design-reference/` directory for an intermediate bundle.

Curated examples live in [fixtures.jsx](../frontend/scripts/design-reference/fixtures.jsx).
UI/theming changes should regenerate the artifacts in the same change; add a
fixture for a genuinely new pattern. Keep custom catalog-shell CSS separate from
the compiled app CSS; do not edit the generated HTML or JSON by hand.

This is a required completion step for any UI/design change (feature, bugfix or
refactor), including role visibility, states and visible copy. Update the actual
demo/fixture as needed, run generation, stale checks and focused design tests,
and review both roles and affected styles. The normal frontend `npm test` now
includes `design:check` so stale generated references cannot silently pass it.
If regeneration/checks are blocked, report the preview as stale/unverified.

Tests cover ID stability/retirement, safe extraction, auth-branch hints, complete
JSX-module coverage, unique IDs, source paths and direct offline Chromium browsing.
Browser checks exercise both roles and all styles, search, deep links, module
browsing, dialogs, duplicate DOM IDs and 320/390/768/1440px widths with no HTTP
requests. Set `DESIGN_BROWSER_PATH` for an installed browser; otherwise Windows
Chrome/Edge or Playwright Chromium is used. Report skipped browser coverage.
They also check fixed chrome after scrolling, semantic ownership borders,
admin-only tags, actual variant selection, demo-only save feedback, guest variant
selection and the source components' responsive bottom sheet.
Additional page-flow coverage creates a binder/deck/custom variant, adds a card,
changes ownership/visibility and Settings controls, follows real Home tiles,
checks guest restrictions and verifies that reloading resets demo data. There
must be no caught render-boundary failures, duplicate DOM IDs or network/API calls.
Role-comparison coverage also asserts no layout jump in either direction,
including first starting as a guest, and retained routes/scroll/counter state.

This catalog is contributor documentation/tooling, not a new production route;
it does not itself require an application release bump or deployment.

## README images

The [root README](../../README.md) shows actual Home, Binders and Settings page
captures from this offline UI, using default-style administrator demo data.
Refresh them after design changes with `npm run docs:screenshots` from the
frontend directory; this regenerates the reference before capture. The stable
PNGs and source/capture/image hashes live in [images/](images/).

`npm run docs:screenshots:check` verifies reference freshness, image hashes,
dimensions and README links without a browser. Normal `npm test` invokes this
combined guard, which includes `design:check`. A UI task is not complete with
stale images; follow the [screenshot skill](../../.github/skills/readme-screenshots/SKILL.md).

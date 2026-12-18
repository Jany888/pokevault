---
name: design-reference
description: Reuse PokeVault UI designs when implementing features or changing interface elements. Look up stable design IDs, inspect their real source, cover admin and guest roles and all styles, and keep the offline design catalog current.
---

# Reuse the project design language

## Before implementing UI

1. Honor the user's design ID or direct catalog link. Otherwise inspect the
   [standalone HTML catalog](../../../build/docs/design-reference.html), or search
   the [source index](../../../build/docs/design-reference.index.json) for the
   relevant control, view, component, token or source path.
   Start with **Combined designs**, **Card states** and **Card windows** for
   complete visual examples. Basic elements are separate; raw JSX is an optional
   advanced source lookup, not a design to imitate.
   **Pages & flows** renders actual page components. Prefer these over static
   compositions when reviewing Home, Binders, Decks, Custom Entries or Settings.
2. Record the chosen IDs, intended behavior, admin/guest role, style and viewport
   in the implementation plan and [PR notes](../../PR_DESCRIPTION.md). Example:
   "Reuse `DS-BTN-OWNERSHIP` in guest/water for the disabled state; change its
   mapped source component, not a local replacement."
3. Inspect the actual source module, caller, props and CSS at the mapped location.
   Line numbers are navigation hints, not identity. Source is authoritative.
   Reuse/import the shared implementation and semantic tokens; do not paste
   generated snapshot HTML or introduce a near-duplicate button/card/modal.
4. If the catalog lacks a suitable pattern or the user's request has material
   gray areas, present the nearest existing IDs with examples and a recommended
   behavior/design, and ask before implementing the dependent part. Continue
   independent investigation while waiting.

Common starting references: `DS-BTN-PRIMARY`, `DS-BTN-SELECTION`,
`DS-INPUT-QUANTITY`, `DS-SURFACE-CARDS`, `DS-CARD-GRID`, `DS-CARD-SUMMARY`,
`DS-PATTERN-MODAL`, `DS-VIEW-HOME`, and `DS-VIEW-COLLECTION`. These are examples,
not an exhaustive whitelist; discover alternatives in the current index.

For combined card behavior, prefer `DS-CARD-OWNERSHIP-STATES`,
`DS-CARD-AVAILABILITY`, `DS-CARD-UNAVAILABLE`, `DS-WINDOW-CARD-DETAILS`, and
`DS-WINDOW-VARIANT-PICKER`. The last is admin-only. Red/orange/green checklist
borders mean missing/partly-owned/owned; availability elsewhere is a separate `!`
hint and must not silently turn a missing card green. Fallback frame colors are
another separate concern (`DS-CARD-FALLBACK-STATES`).

## What the IDs mean

- `DS-*`: curated component snapshots, CSS fixtures, or explicitly labeled
  compositions; the catalog identifies which kind each example is.
- `SRC-*`: a source module, including routed, nested and legacy/unrouted modules.
- `EL-*`: a particular JSX source element/component invocation. Every non-test
  JSX module under `src` is parsed, including nested controls and display markup.
- `TOKEN-*`: a source-defined root CSS custom property. Reuse its name instead
  of hardcoding its resolved color/value.

All IDs work as catalog hash links, e.g.
[primary action, admin/default](../../../build/docs/design-reference.html?role=admin&theme=default#DS-BTN-PRIMARY)
or [home, guest/water](../../../build/docs/design-reference.html?role=guest&theme=water#DS-VIEW-HOME).
Use Copy ID, Copy direct link or Copy agent reference in the inspector. Multiple
instances of the same rendered component still have distinct `EL-*` source IDs.

## Verify the real behavior, not just a snapshot

Follow the [Styles Rule](../styles.md) for every current selectable style.
Check admin and guest behavior, including read-only/hidden/admin-only actions,
public-visibility settings, keyboard/focus states, disabled/loading/error/empty
states and mobile layouts. The role toggle is demo presentation, not an auth test.

Actual shared primitives are rendered to static markup with demo props; CSS
fixtures and composed layouts are labeled separately. Extracted source previews
do not execute component code: data expressions/custom components are slots,
branch classification is partial, and positioning is constrained to the canvas.
Use the source/live app tests for portals, dialogs, tooltips, network states,
full page behavior and authorization. Never infer a permission from the catalog.

The **Open window** actions mount the real admin `VariantPicker`, `CataloguePicker`
or guest `PublicCardDetails` components with local demo cart/auth/settings adapters.
They allow reviewing variant selection, inputs, thumbnails, responsive modal/
sheet layout and read-only differences. Real React Query executes against a
mock API module backed only by in-memory objects, never the application's HTTP
client or backend. Source links follow the selected role. These are working
offline demonstrations, not authenticated production sessions or backend tests.

Page references include `DS-VIEW-HOME`, `DS-VIEW-BINDERS`, `DS-VIEW-DECKS`,
`DS-VIEW-CUSTOM-ENTRIES`, `DS-VIEW-SETTINGS` and `DS-VIEW-COLLECTION`.
`DS-WINDOW-ADD-CARDS` opens the actual card picker. A page can navigate between
implemented demo routes; **Open page demo** provides a larger viewport. Preserve
the real Home tile list and page layout by importing the source component rather
than inventing a simplified replacement. Mark unsupported routes explicitly.

Scanner references are `DS-SCANNER-QUICK` (actual scanner with virtual camera and
pausing one-card results) and `DS-SCANNER-BATCH` (actual queue/retake flow).
Exercise both with the admin role; guests cannot scan. The offline adapter
generates camera pixels and simulates recognition/retakes, never accesses a real
device, contacts a provider, or persists uploads. Contact fields start empty and
hidden; use fictitious values only when demonstrating publication/Discord links.

Interactive controls must visibly respond: counters update values, selection/
ownership controls change state/color, tabs switch content, and demo list/custom
entry forms update the local dataset. Demo writes reset on reload or Reset demo
data. External downloads, print/export, camera access and real service operations
are disabled or simulated. Document the adapter boundary and do not claim a
demo save changes application data. Copy agent reference includes the demo route.

Module visibility tags follow route guards and transitive local imports. Shared
or conditional visibility is labeled separately from admin-only and unrouted
code. Verify runtime conditions before changing permissions. Keep the sidebar
and role/style toolbar attached while scrolling; on narrow screens the sidebar
becomes fixed horizontal navigation above the toolbar.

Admin/guest buttons compare the **same example in place**. Keep the current
section/filter/page, document position, nested preview scroll and navigated demo
route. Do not remove/reorder cards or rebuild every React root on role changes.
Reserve comparison space for both layouts; an admin-only view shows a same-space
"not visible to guests" state, not a collapsed card that shifts the page. The
larger page demo also has role controls and must preserve its current route.

## Keep the reference current

From [build/frontend/](../../../build/frontend/) after relevant changes:

```sh
npm run design:generate
npm run design:check
npm run test:design
```

These are mandatory for **every** UI/design change, whether a feature, bugfix or
refactor. Do not finish with a stale artifact or merely promise to regenerate
later. The normal `npm test` includes `design:check` as an automated guard.

Also refresh [README images](../readme-screenshots/SKILL.md) **only when adding a new page/tool, making a major visual/layout change, or explicitly requested** (use `npm run docs:screenshots -- --only=<names>` to update just the affected views; the `<0.5%` pixel-diff guard skips subpixel noise). `npm run docs:screenshots:check` wraps `design:check` plus PNG integrity and `README.md` link validation without forcing full screenshot recaptures on minor code edits. Normal `npm test` runs this check automatically.

Generation compiles existing project CSS/themes, renders shared primitives with
demo-only contexts, parses all source JSX and updates the HTML/index. It requires
the frontend's locked development dependencies and compatible Node, not a backend.
Inspect the generated changes and verify the referenced example still represents
the implementation. Add a curated case in
[fixtures.jsx](../../../build/frontend/scripts/design-reference/fixtures.jsx)
for a genuinely new reusable design or meaningful state/role difference.

Keep the append-only [ID registry](../../design-reference/ids.json). Do not delete,
renumber or repurpose IDs. Removed elements are marked inactive; exact/semantic
matches preserve IDs across normal edits. Ambiguous identical controls, moved
files, changed semantic labels or major JSX restructuring can require an explicit
reviewed remap. Verify IDs cited by the user after such changes; never claim an
automatic structural match guarantees identity.

Update this skill and the [catalog guide](../../../build/docs/DESIGN_REFERENCE.md)
if generation, fidelity, source layout, ID rules or review controls change.
Do not load runtime images/databases, make real API calls, start the app against
live storage, or change auth just to populate the reference.

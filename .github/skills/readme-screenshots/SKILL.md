---
name: readme-screenshots
description: Maintain PokeVault's multi-tab user docs (README.md, docs/*.md), generated app screenshots in build/docs/images/, and the GitHub Pages static Live Demo whenever features, page layouts, styles, components, or demo data change.
---

# Keep User Docs, App Screenshots & Live Demo Matched to the UI

PokeVault maintains a multi-tab documentation entrypoint and a static GitHub Pages Live Demo powered by the same offline demo adapters:

- [README.md](../../../README.md): concise overview, Live Demo CTA, highlight screenshots, and quick start.
- [docs/FEATURES.md](../../../docs/FEATURES.md): full visual walkthrough of all generated app screenshots in [build/docs/images/](../../../build/docs/images/).
- [docs/INSTALL.md](../../../docs/INSTALL.md): Docker build/start commands, pre-built card database in GitHub Releases, syncing, FlareSolverr, and upgrades.
- [docs/SELF_HOSTING.md](../../../docs/SELF_HOSTING.md): reverse proxy, HTTPS, guest visibility rules, and sharing/QR codes.
- [docs/FAQ.md](../../../docs/FAQ.md): common troubleshooting, password reset, Cloudflare/FlareSolverr, and backups.
- [build/README.md](../../../build/README.md): detailed operating guide (keep intact).
- [Live Demo](../../../build/frontend/scripts/live-demo/app.jsx) + [.github/workflows/pages.yml](../../../.github/workflows/pages.yml): full-screen offline interactive app deployed automatically to GitHub Pages (`npm run demo:build`).

Do not overwrite unrelated README edits or duplicate hardcoded version numbers outside the versioned files.

## Refresh after UI / design changes

Any UI/design change must keep the design reference, generated screenshots, user-facing doc tabs, and Live Demo current. This applies to new features, bugfixes, refactors, visible copy, styles, interactive states, and demo-data changes. Always capture from the real offline components — never invent mockups or capture from a user's live database.

From [build/frontend/](../../../build/frontend/) with locked dependencies installed:

```sh
npm run docs:screenshots
npm run docs:screenshots:check
npm run test:design
npm run demo:build
```

The [capture script](../../../build/frontend/scripts/update-readme-screenshots.mjs) regenerates [design-reference.html](../../../build/docs/design-reference.html), opens each real offline page/window with demo data (default theme), strips reference chrome, waits for fonts/images, and writes stable PNGs into [build/docs/images/](../../../build/docs/images/) plus their SHA-256 manifest [screenshots.json](../../../build/docs/images/screenshots.json):

- **Core README-enforced images (`readme: true`):** `homepage.png`, `binders.png`, `settings.png` (plus `homepage-guest.png`, `binder-planner.png`, `shops.png`, `proxies.png` highlighted in `README.md`).
- **Full gallery images (showcased in `docs/FEATURES.md`):** `homepage-guest.png`, `decks.png`, `binder-detail.png`, `custom-entries.png`, `collections.png`, `graded.png`, `shops.png`, `shop-detail.png`, `proxies.png`, `saved-views.png`, `cart.png`, `card-search.png`, `pokedex.png`, `trades.png`, `binder-planner.png`, `add-cards.png`, `quick-scanner.png`, `card-details.png`.

## When Adding a New Feature, Tool, or Page

Whenever a new user-facing page, tool, or major visual capability is added (or an existing one is renamed/removed):

1. **Wire offline demo support:** Add/update mock data in [demo-api.mjs](../../../build/frontend/scripts/design-reference/demo-api.mjs), add the route to [page-previews.jsx](../../../build/frontend/scripts/design-reference/page-previews.jsx) (for screenshots & design reference) and [live-demo/app.jsx](../../../build/frontend/scripts/live-demo/app.jsx) (for the GitHub Pages Live Demo).
2. **Add, replace, or remove screenshots:** Update `captures` in [update-readme-screenshots.mjs](../../../build/frontend/scripts/update-readme-screenshots.mjs), run `npm run docs:screenshots`, and visually inspect the new/updated PNGs for clipping, missing assets, or loading/error states. Remove obsolete PNGs if a feature is removed.
3. **Update user-facing doc tabs:**
   - Embed new/updated screenshots and descriptions in [docs/FEATURES.md](../../../docs/FEATURES.md) (and highlight flagship features in [README.md](../../../README.md)).
   - Update [docs/INSTALL.md](../../../docs/INSTALL.md) if build steps, env vars, sync jobs, or database/release steps changed.
   - Update [docs/SELF_HOSTING.md](../../../docs/SELF_HOSTING.md) if guest visibility or sharing rules changed.
   - Update [docs/FAQ.md](../../../docs/FAQ.md) if new common setup/troubleshooting questions apply.
4. **Verify all guards:** Run `npm run docs:screenshots:check`, `npm run test:design`, and `npm run demo:build`.

## Renderer and freshness guard

Capturing needs compatible Node, Playwright, and Chromium (Chrome/Edge on Windows is detected automatically; set `DESIGN_BROWSER_PATH` otherwise). No backend, Docker stack, runtime folder, or network is needed. Never read real `.env`, auth state, uploads, or live databases.

`docs:screenshots:check` needs no browser: it verifies design-reference freshness, script/source hashes, all PNG hashes/dimensions, and `README.md` references for `readme: true` entries via [screenshots.json](../../../build/docs/images/screenshots.json). Do not hand-edit `screenshots.json` to bypass stale images.

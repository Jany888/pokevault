---
name: readme-screenshots
description: Maintain PokeVault's multi-tab user docs (README.md, docs/*.md), generated app screenshots in build/docs/images/, and the GitHub Pages static Live Demo when adding new pages/tools or making major visual/layout changes.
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

## When to Regenerate Screenshots (Avoid Unnecessary Churn)

**Only regenerate PNG screenshots when:**

- A **new user-facing page, tool, or major window** is added (or renamed/removed).
- An existing captured view has a **major visual or layout change** (new sections, cards, navigation tiles, header icons, or redesign).
- The user **explicitly asks** to refresh screenshots.

**Do NOT regenerate screenshots** for backend-only changes, bugfixes, refactors, minor copy/spacing tweaks, or non-visual logic changes. For those, run `npm run design:generate` (if JSX changed) and `npm run docs:screenshots:check` — the check verifies PNG integrity and `README.md` references without forcing full recaptures.

Always capture from the real offline components — never invent mockups or capture from a user's live database.

## Targeted Capture & Pixel-Diff Guard

From [build/frontend/](../../../build/frontend/) with locked dependencies installed:

```sh
# Regenerate ONLY the specific affected screenshot(s) (fast, leaves others untouched):
npm run docs:screenshots -- --only=homepage,homepage-guest,card-scanner

# Full recapture (only when a global theme/shell change affects all views):
npm run docs:screenshots

# Optional flags:
#   --threshold=0.5   Skip overwriting PNGs with <0.5% changed pixels (default; ignores subpixel/AA jitter)
#   --force           Bypass the pixel-diff guard and overwrite selected PNG(s) anyway
#   --check           No-browser integrity check (design:check + PNG dimensions/SHA-256 + README links)
#   --check --strict  Also enforce exact sourceHash/specHash match in screenshots.json

npm run docs:screenshots:check
npm run test:design
npm run demo:build
```

The [capture script](../../../build/frontend/scripts/update-readme-screenshots.mjs) regenerates [design-reference.html](../../../build/docs/design-reference.html), opens only the selected real offline pages/windows with demo data (default theme), strips reference chrome, waits for fonts/images, compares RGBA pixels against existing on-disk PNGs (skipping writes when `<0.5%` of pixels changed), and updates [screenshots.json](../../../build/docs/images/screenshots.json):

- **Core README-enforced images (`readme: true`):** `homepage.png`, `binders.png`, `settings.png` (plus `homepage-guest.png`, `binder-planner.png`, `shops.png`, `proxies.png`, `card-scanner.png` highlighted in `README.md`).
- **Full gallery images (showcased in `docs/FEATURES.md`):** `homepage-guest.png`, `decks.png`, `binder-detail.png`, `custom-entries.png`, `collections.png`, `graded.png`, `shops.png`, `shop-detail.png`, `proxies.png`, `card-scanner.png`, `saved-views.png`, `cart.png`, `card-search.png`, `pokedex.png`, `trades.png`, `binder-planner.png`, `add-cards.png`, `quick-scanner.png`, `card-details.png`.

## When Adding a New Feature, Tool, or Page

Whenever a new user-facing page, tool, or major visual capability is added (or an existing one is renamed/removed):

1. **Wire offline demo support:** Add/update mock data in [demo-api.mjs](../../../build/frontend/scripts/design-reference/demo-api.mjs), add the route to [page-previews.jsx](../../../build/frontend/scripts/design-reference/page-previews.jsx) (for screenshots & design reference) and [live-demo/app.jsx](../../../build/frontend/scripts/live-demo/app.jsx) (for the GitHub Pages Live Demo).
2. **Capture only affected screenshots:** Update `captures` in [update-readme-screenshots.mjs](../../../build/frontend/scripts/update-readme-screenshots.mjs), run `npm run docs:screenshots -- --only=<affected-names>`, and visually inspect the new/updated PNGs for clipping, missing assets, or loading/error states. Remove obsolete PNGs if a feature is removed.
3. **Update user-facing doc tabs:**
   - Embed new/updated screenshots and descriptions in [docs/FEATURES.md](../../../docs/FEATURES.md) (and highlight flagship features in [README.md](../../../README.md)).
   - Update [docs/INSTALL.md](../../../docs/INSTALL.md) if build steps, env vars, sync jobs, or database/release steps changed.
   - Update [docs/SELF_HOSTING.md](../../../docs/SELF_HOSTING.md) if guest visibility or sharing rules changed.
   - Update [docs/FAQ.md](../../../docs/FAQ.md) if new common setup/troubleshooting questions apply.
4. **Verify all guards:** Run `npm run docs:screenshots:check`, `npm run test:design`, and `npm run demo:build`.

## Renderer and Integrity Guard

Capturing needs compatible Node, Playwright, and Chromium (Chrome/Edge on Windows is detected automatically; set `DESIGN_BROWSER_PATH` otherwise). No backend, Docker stack, runtime folder, or network is needed. Never read real `.env`, auth state, uploads, or live databases.

`docs:screenshots:check` needs no browser: it verifies `design:check`, confirms every screenshot in `captures` exists with matching dimensions and SHA-256 in [screenshots.json](../../../build/docs/images/screenshots.json), and checks `README.md` references for `readme: true` entries. Do not hand-edit `screenshots.json` to bypass broken or missing images.

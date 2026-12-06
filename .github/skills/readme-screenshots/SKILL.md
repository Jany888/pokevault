---
name: readme-screenshots
description: Maintain PokeVault's root README UI images when page layouts, styles, components or demo data change. Capture the actual offline Home, Binders and Settings views and verify screenshot freshness without touching application data.
---

# Keep README screenshots matched to the UI

Use the [root README](../../../README.md) as the concise project/build/run
entrypoint. Keep the detailed [operating guide](../../../build/README.md) in place.
Do not overwrite unrelated README edits or duplicate hardcoded version numbers.

## Refresh after design changes

Any UI/design change must keep both the design reference and README screenshots
current. This applies to features, bugfixes, refactors, visible copy, styles,
interactive states and fixture/demo-data changes. Use actual page captures, not
an invented redesign or screenshots from a user's live collection.

From [build/frontend/](../../../build/frontend/) with locked dependencies installed:

```sh
npm run docs:screenshots
npm run docs:screenshots:check
npm run test:design
```

The [capture script](../../../build/frontend/scripts/update-readme-screenshots.mjs)
first regenerates the UI reference, then opens its real Home, Binders and Settings
components with administrator/default-style demo data. It removes only the
reference chrome for capture, waits for fonts/images, and replaces these stable files:

- [homepage.png](../../../build/docs/images/homepage.png): the full Home page,
  including the portfolio and complete navigation tile set.
- [binders.png](../../../build/docs/images/binders.png): overview and visibility controls.
- [settings.png](../../../build/docs/images/settings.png): General/appearance overview.

Keep the filenames and relative README image links stable. Review all three
images after rendering for clipping, missing assets, loading/error states and
incorrect demo content. The README must identify them as demo-data captures.
Use [the interactive reference](../../../build/docs/design-reference.html) to
review other styles and role differences; three README images do not replace
the required all-style/admin/guest UI verification.

## Renderer and freshness guard

Capturing needs compatible Node, the frontend's existing Playwright dependency,
and Chromium. Installed Chrome/Edge on Windows is detected automatically. Set
`DESIGN_BROWSER_PATH` for another executable or install Playwright Chromium.
No app/backend, account, Docker stack, runtime directory or network is needed.

The script captures from source-backed offline components and demo adapters.
Never read real environment files, auth state, user uploads or databases to make
the README more realistic. Do not start the app against existing storage.

`docs:screenshots:check` needs no browser: it checks design-reference freshness,
the capture-script/source hashes, image hashes/dimensions and README references
using [screenshots.json](../../../build/docs/images/screenshots.json).
Normal `npm test` invokes this combined preview/image guard. Do not hand-edit the
manifest to bypass stale images. Generate images first, then inspect and check.

If the renderer is unavailable, report screenshot refresh as blocked/unverified;
do not claim that old images reflect a changed UI. For a new advertised page,
update the script's capture list and root README together, regenerate, and adjust
this skill and [design guidance](../design-reference/SKILL.md) as needed.

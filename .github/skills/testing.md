# Testing

Read the current manifests/configurations rather than assuming a tool exists.
The frontend uses JavaScript, Node's test runner, Vitest and Playwright; the
backend uses Python `unittest`. No dedicated lint command was found.

## Frontend (working directory: [build/frontend/](../../build/frontend/))

```sh
npm ci
npm test
npm run build
```

`npm test` runs translation validation, selected Node script tests, and Vitest
against `src`. For a focused regression: `npx vitest run src/path/to/file.test.js`.
Follow adjacent `.test.js` / `.test.jsx` files; do not assume a DOM testing library
or jsdom is installed. Use [the manifest](../../build/frontend/package.json) as the
command source of truth.

Browser tests live in [tests/visual/](../../build/frontend/tests/visual/):

```sh
npx playwright install chromium
npm run test:visual
```

[playwright.config.js](../../build/frontend/playwright.config.js) starts Vite on
port 4173 and runs desktop/mobile projects. Mock API responses following existing
tests instead of calling a live backend. Install WebKit before running
`npm run test:visual:webkit` or `npm run test:visual:mobile-webkit`.
Snapshot updates (`npm run test:visual:update`) require reviewing the resulting
images; do not accept changes simply to make a test pass.

### Offline design reference

From the frontend directory, `npm run design:generate` regenerates the standalone
catalog, source index and persistent ID registry. `npm run design:check` detects
stale artifacts without rewriting them. Run `npm run test:design` for extraction,
ID stability, full module coverage and offline Chromium smoke tests covering both
roles, every source-defined style, deep links, search and mobile widths.
The browser test uses installed Chrome/Edge on Windows or Playwright Chromium;
set `DESIGN_BROWSER_PATH` to an explicit executable if needed. Missing Playwright
Chromium is reported as a skip locally (a failure in CI), not as verified coverage.
No backend, credentials, data directory or live integration is used. See
[the catalog guide](../../build/docs/DESIGN_REFERENCE.md) for limitations.
The focused checks also verify semantic ownership borders across all styles,
fixed navigation/toolbars while scrolling, nested-module guest-visibility tags,
and the real offline admin variant picker / guest card-detail dialogs. Queries and
mutations run against the in-memory demo API only, not the application backend.
Page-flow checks verify Home navigation tiles, creating binders/decks/custom
variants, adding a card, ownership counters/border changes, visibility toggles,
Settings tabs and theme switching, and reset-on-reload behavior. Check for caught
render-boundary errors as well as browser errors and unintended API/image requests.
The role-comparison regression checks desktop/mobile document position, equal
comparison space, retained counter state, nested scroll and navigated routes,
including role switches inside the larger page preview. Normal `npm test` runs
`design:check`; any UI change must regenerate the preview before that guard passes.

README image maintenance uses `npm run docs:screenshots` and
`npm run docs:screenshots:check`. The update captures actual offline pages with
demo data; the check invokes `design:check` and validates image/source hashes,
dimensions and README links without launching a browser. Normal `npm test`
uses this combined guard. See [the screenshot skill](readme-screenshots/SKILL.md).

## Backend (working directory: [build/backend/](../../build/backend/))

Use Python 3.11 as in the Docker image, in a dedicated ignored virtualenv:

```sh
python -m pip install -r requirements.txt
python -m unittest discover -s tests -p test_sqlite_database.py -v
```

Follow [test_sqlite_database.py](../../build/backend/tests/test_sqlite_database.py):
use temporary directories/databases, close sessions/connections, and clean up
only test-owned resources. Isolate `DATABASE_URL`, `DATABASE_PATH`, network
calls and runtime directories before importing application code. For a full
suite, inspect environment-dependent tests first, then run
`python -m unittest discover -s tests -v` in that isolated environment.
Some tests skip when dependencies are absent; report skips, not just exit status.

## Coverage expectations

Add meaningful acceptance/regression coverage; avoid tests that just mirror the
implementation. Cover style-dependent behavior per [styles.md](styles.md).
Run focused checks first, then broader checks when warranted. Never use the
user's database, environment credentials, runtime files, or a live integration
as default fixtures. Report exact commands, pass/fail/skipped results and blocks.

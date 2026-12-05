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

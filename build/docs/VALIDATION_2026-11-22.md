# Validation — 22 November 2026

The scanner switch and Pokédex retry/diagnostic changes pass their focused
checks. The complete repository test suites are **not all green**. The later
container traceback identified the Pokédex 500 as a bundled catalogue hidden
by the runtime data mount. That cause was reproduced and fixed; see the follow-up
below. The earlier full-suite results remain recorded rather than being replaced
with a claim that every test passes.

## Changes checked

- The administrator's **Enable AI scanner** switch defaults to off and uses the
  existing settings table. No database migration is needed.
- Disabling dims and disables the AI settings, hides scan buttons in the cart
  and Card Search, rejects new uploads and connection tests, and pauses queue
  dispatch. Saved credentials, configuration, and existing results remain.
- Re-enabling permits scanning and resumes queued work.
- Pokédex loading failures offer **Try again**. The administrator sees the HTTP
  status and failed API path; guests do not receive those diagnostics or raw
  server exception details.

## Results

| Check | Result |
| --- | --- |
| Frontend unit tests | 421 passed in 66 files; 10 additional Node script tests passed. |
| Production frontend build | Passed. |
| Focused scanner and Pokédex backend tests | 166 passed. |
| Full backend suite, earlier run | 1,525 run: 1,430 passed, 26 failures, 12 errors, 57 skipped. |
| Focused desktop/phone browser tests | 8 passed: switch persistence and disabled controls, hidden cart scan button, enabled scanning into cart, Pokédex error recovery, and guest diagnostic privacy. |
| Full Chromium desktop/phone suite | 698 run: 510 passed and 188 failed, in 14.9 minutes. |
| WebKit artwork stress check | Passed after supplying the same authenticated API fixture used by the Chromium gallery checks. |
| Mobile WebKit suite | 14 of 16 passed initially; both timeout cases passed on isolated rerun after giving the multi-page audits appropriate time budgets. Layout assertions were retained. |
| Follow-up bundled-resource regressions | 144 run: 143 passed; the existing catalogue-language test still expects an ORM object instead of the endpoint's dictionary. Both new mount-layout regressions passed. |
| Follow-up deployment configuration tests | 18 passed, including Compose storage locations and Docker COPY inputs. |

## Imported database and images

The updated imported database contains 51,476 cards. It was opened using SQLite
read-only connections with `PRAGMA query_only=ON`; production application rows
were not changed. Both authenticated and published guest requests succeeded for
English/Japanese Pokédex overviews, grouped/form modes, representative species
details, card lists, and the collection-language list. All eight preferred card
images in the current Pokédex returned HTTP 200. Cached official artwork also
returned HTTP 200.

SQLite `quick_check` returned `ok`, and `foreign_key_check` reported no violations.
The existing schema version remains 1.

The imported image directory contains artwork, but no sprite directory. A
missing sprite returned 404 during the audit with downloading deliberately
disabled. That is separate from the reported HTTP 500; existing artwork loaded.
Remote card-image downloads were blocked in the read-only audit, and cached
exchange rates were used.

## Full-backend failures requiring follow-up

The focused new-feature tests passed. The full-suite failures break down as
follows; these results do not justify changing production behavior solely to
satisfy older expectations.

| Area | Failing/error cases | Finding |
| --- | ---: | --- |
| Binder quantities/optimizer | 4 | Fixtures rely on older pricing columns and optimization assumptions. |
| Catalogue language | 1 | Test expects an ORM card object; the endpoint now returns a serialized dictionary. |
| Guest binders and summary | 5 | Tests seed legacy EUR prices while the current default provider is TCGCollector. |
| JWT secret persistence | 8 | The local Windows harness cannot execute Linux `fcntl` locking. |
| Legacy single-user mode | 9 | Tests expect removed unauthenticated/single-user behavior. Current authentication requires administrator login. |
| Own-photo optimization | 1 | Recommendation fixture assumes older pricing behavior. |
| Product ledger | 1 | Legacy-column valuation expectation. |
| Public binder serialization | 1 | Legacy-column valuation expectation. |
| Public wishlist/deck values | 1 | Legacy-column valuation expectation. |
| Scanner trace permissions | 3 | POSIX file/directory permission assertions differ on Windows. |
| Trade values | 3 | Legacy-column valuation expectations. |
| Reverse-image sync | 1 | Global running-status assertion failed in the full run; the exact test passed on isolated rerun. A test interaction remains to investigate. |

The skipped tests primarily require an isolated PostgreSQL service or optional
dependencies. This application is currently deployed with SQLite. Tests ran on
Windows using isolated scratch databases; Linux/container-specific behavior
still requires the Docker smoke test on a Docker-enabled host.

## Full-browser failures requiring follow-up

All 698 configured Chromium cases ran. Many failures use former collection,
binder, deck, search, and settings routes or API fixtures. Examples include
tests expecting the removed Analytics screen and an old two-button public Home
navigation. The logout privacy test successfully checked the public-only value
before failing on that outdated navigation count.

Four screenshot cases lack Windows reference images; the repository contains
Linux baselines. Automatically generated Windows reference files were removed
after the run rather than accepted as reviewed baselines. Other remaining
assertions, including mobile release-date/tag markup and interactions, still
need investigation. The 188 failures must not all be dismissed as platform
differences or described as resolved.

| Browser test file | Failed cases across desktop/phone |
| --- | ---: |
| `advanced-search.spec.js` | 6 |
| `bulk-removal.spec.js` | 34 |
| `card-pages.spec.js` | 106 |
| `card-system.spec.js` | 5 |
| `catalogue-navigation.spec.js` | 2 |
| `checklists.spec.js` | 16 |
| `custom-card-photo.spec.js` | 4 |
| `filter-panels.spec.js` | 6 |
| `navigation-and-search.spec.js` | 1 |
| `scanner-settings.spec.js` | 2; both are the older sync-controls case, not scanner enable/disable. |
| `set-presentation.spec.js` | 6 |

Local browser failure details and screenshots are in
[the test-results directory](../frontend/test-results/). No Docker/container
runtime verification was possible on this host because Docker is unavailable.

## Follow-up: deployed Pokédex error identified and fixed

The subsequent container traceback shows
`FileNotFoundError: /app/data/pokedex.json`. Compose mounts the host's persistent
data directory over `/app/data`, hiding the catalogue originally shipped there
inside the image. Ordinary source-tree tests did not simulate that mount.

The immutable [Pokédex catalogue](../backend/static/pokedex.json) now lives in
the backend's static directory, at `/app/static/pokedex.json` in the image.
Bundled PriceCharting price and artwork seeds had the same location problem and
were moved there too. Their bytes were preserved, and their readers were updated.
Runtime caches, custom images, credentials, and the database retain their
existing paths. No database migration or user-data copying is needed.

A cold-start regression first reproduced the exact missing-file failure with
an empty runtime data directory. After the fix, the same test successfully
loads English/Japanese grouped and form overviews, species details, and the
published guest Pokédex, without creating files in the mounted directory.
A separate regression checks both bundled PriceCharting seeds under that layout
without making network requests.

Both Dockerfiles now validate all three bundled JSON assets during builds.
The container smoke script mounts the entire runtime data directory with
`volume-nocopy`, checks cold catalogue loading and authenticated/public Pokédex
HTTP requests, and retains the mount across container replacement. Its shell
syntax was checked locally; Docker runtime execution remains unavailable here.

Rebuild the container to apply the fix:

```bash
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

Merely restarting an existing image does not install the fix. The separate
PriceCharting HTTP 403/Cloudflare cooldown is not changed by this resource fix.

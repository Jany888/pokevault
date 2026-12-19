# AI contributor guide

This is the canonical repository-wide guide. The root [AGENTS.md](../AGENTS.md)
is a discovery entrypoint; maintain the full instructions here.

## Communication default: quiet work, concise result

- Complete the work thoroughly; reduce narration, not reasoning or capability.
  Do not lower models, reasoning settings, context quality or required checks.
- Omit routine acknowledgments, plans, tool-call narration, repeated progress
  reports and raw success logs. When host instructions require updates, use one
  short sentence at the minimum required cadence; necessary approvals still apply.
- Ask immediately for blocking decisions or material behavior that cannot be
  inferred safely. Continue independent work. Put genuinely non-blocking questions
  last in the final response; never treat silence as approval.
- Finish with a brief summary of changes, actual verification and blockers, plus
  useful links. Keep technical meaning, commands, errors and limitations exact.
  Avoid repeating the task, listing every file or offering unrequested follow-up.
- Use targeted searches/line ranges and compact success output; retain the full
  relevant evidence and failure diagnostics. Do not reread unchanged long files.

Optional copy/paste entrypoint: [initial prompt](prompts/initial.md).

## Project and layout

PokeVault is a React 18 / JavaScript (ES modules) frontend using Vite 8,
Tailwind CSS 4, React Query, and React Router, backed by Python FastAPI and
SQLAlchemy. The current deployment uses SQLite and Docker Compose with nginx
and the API in one app container; the base Compose file also defines FlareSolverr.
Older PostgreSQL-related code does not mean the current app supports PostgreSQL.

**`build/` is application source, not disposable build output. Keep it tracked.**
Do not move it or recreate the former root frontend/backend layout as part of
unrelated work.

| Location | Purpose |
| --- | --- |
| [build/frontend/src/](../build/frontend/src/) | React pages, components, hooks, contexts, CSS, translations |
| [build/frontend/public/](../build/frontend/public/) | Public web assets |
| [build/frontend/tests/](../build/frontend/tests/) | Playwright browser tests; unit tests also live beside source |
| [build/backend/](../build/backend/) | FastAPI entrypoint, models, schemas, API routes and services |
| [build/backend/tests/](../build/backend/tests/) | Python unittest regression tests |
| [build/backend/static/](../build/backend/static/) | Bundled catalogue/source assets; not live database storage |
| [build/backend/data/](../build/backend/data/) | Legacy bundled JSON fixtures plus ignored local database storage |
| [build/scripts/](../build/scripts/), [build/backend/scripts/](../build/backend/scripts/) | Existing automation and maintenance scripts |
| [build/docs/](../build/docs/) | Architecture and domain documentation |
| [build/docs/images/](../build/docs/images/) | Source-backed app screenshots (22 views) and integrity manifest |
| [docs/](../docs/) | User-facing GitHub documentation tabs (`FEATURES.md`, `INSTALL.md`, `SELF_HOSTING.md`, `FAQ.md`) |
| [.github/workflows/pages.yml](workflows/pages.yml) | GitHub Actions workflow building & deploying the offline static Live Demo to GitHub Pages |
| [.github/prompts/](prompts/), [.github/skills/](skills/) | Reusable task templates and focused contributor guidance |
| [docker-compose.yml](../docker-compose.yml) | Tracked base local deployment configuration |
| `build/tmp/` | Ignored local scratch folder for temporary agent questionnaires, draft plans, and working notes; never commit |
| [data/](../data/), [db/](../db/), [backups/](../backups/) | Private runtime files; never commit |

## Styles Rule

The application settings expose multiple selectable styles. When implementing
ANY new feature, you MUST:
1. Locate the settings module and enumerate the available styles.
2. Ensure the feature works correctly under EVERY style, or explicitly
   document which styles it supports and why.
3. Update the styles documentation if a new style-relevant option is added.
4. Add/update tests that cover each style where behavior differs.

See [skills/styles.md](skills/styles.md) for the current nine theme IDs,
settings entrypoint, theme hook, CSS definitions, and verification guidance.
Re-enumerate from source rather than relying on this snapshot.

## Clarify feature behavior before implementing it

When a new feature has gray areas that affect observable behavior, ask the user
before implementing the ambiguous part. Check existing settings, docs, tests,
and prior answers first; do not ask again about behavior already specified.

Explain the uncertainty with a concrete example and offer plausible behaviors,
including a recommended choice and its tradeoff. For example: "When a card is
already in the binder, should Add increase its quantity or reject the duplicate?
I recommend increasing quantity, with confirmation, because ..." Ask about
meaningful edge cases, permissions, persistence and style-specific differences,
not routine implementation details. Continue independent work while awaiting an
answer, but do not treat silence as approval for the dependent behavior. Record
the answer in acceptance criteria, tests, docs and the PR summary as appropriate.

## Required AI workflow maintenance

These are repository-local skill entrypoints; read the applicable document even
when it is not listed in a client's installed skill catalog.

| When | Skill / outcome |
| --- | --- |
| Starting and completing a change-producing task | [Versioning](skills/versioning/SKILL.md): propose a justified version, update it when no other mechanism owns the bump, and maintain the fixed-name [PR description](PR_DESCRIPTION.md) |
| Files, behavior, commands, settings, or architecture change | [Documentation](skills/documentation/SKILL.md): update affected product docs, AI guide, prompts and skill docs in the same change |
| Adding/changing external fetches or diagnosing blocked pages | [FlareSolverr](skills/flaresolverr/SKILL.md): choose the existing direct transport or bounded browser fallback appropriately |
| Implementing or changing UI / new features | [Design reference](skills/design-reference/SKILL.md): review existing designs by stable ID, inspect their source, reuse components/tokens, and regenerate the catalog for UI changes |
| New pages/tools, major visual/layout changes, or README/docs updates | [README screenshots & Live Demo](skills/readme-screenshots/SKILL.md): wire offline demo routes/fixtures, regenerate **only affected** screenshots (`npm run docs:screenshots -- --only=...`) when a page/tool is added or visually redesigned (skip for minor tweaks/bugfixes/refactors), update affected `README.md` & `docs/*.md` tabs, and verify `docs:screenshots:check` + `demo:build` |

Initialize the PR description at the start of an editing task and reconcile it
before finishing. Keep one current change-set summary, not a growing history of
old PRs. Replace/reinitialize an existing summary only on `main` when starting a
confirmed new change set. On other branches, preserve accumulated committed and
uncommitted PR changes and reconcile/append; a clean worktree or unchanged version
does not mean earlier branch commits have shipped. Follow the versioning skill's
branch/base checks before deciding. Do not repeatedly bump a version as work
continues in the same PR.
Read-only reviews and advice do not create summaries or mutate version files.
The presence of local bump scripts is not proof of automatic release automation.

## Commands

Run root Docker commands from the repository root. Run frontend commands from
[build/frontend/](../build/frontend/) and backend commands from
[build/backend/](../build/backend/).

| Task | Command |
| --- | --- |
| Frontend install | `npm ci` |
| Frontend dev | `npm run dev` (Vite proxies `/api` to port 8000) |
| Frontend build | `npm run build` |
| Static Live Demo build | `npm run demo:build` (outputs GitHub Pages static bundle to `build/frontend/dist-demo/`) |
| Screenshots & design checks | `npm run design:generate`, `npm run docs:screenshots -- --only=<names>`, `npm run docs:screenshots:check`, `npm run test:design` |
| Frontend checks/tests | `npm test` (translations, stale-preview guard, Node tests, Vitest) |
| Focused frontend unit tests | `npx vitest run src/path/to/file.test.js` |
| Browser tests | `npx playwright install chromium`, then `npm run test:visual` |
| Clickable E2E tests (sample data) | `npm run test:e2e` (headless Desktop + Mobile), `npm run test:e2e:ui`, `npm run test:e2e:headed`, `npm run test:e2e:fullstack` |
| WebKit tests | Install WebKit, then `npm run test:visual:webkit` or `npm run test:visual:mobile-webkit` |
| Backend install | Activate a dedicated virtualenv, then `python -m pip install -r requirements.txt` |
| Backend dev | `python -m uvicorn main:app --reload --port 8000` (use a separate disposable database and runtime directories) |
| Focused backend tests | `python -m unittest discover -s tests -p test_sqlite_database.py -v` |
| Backend suite | `python -m unittest discover -s tests -v` (isolated test environment only; inspect environment-dependent tests first) |
| Compose source build/run | `docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build` |
| Compose status | `docker compose ps` |

No dedicated lint script/configuration was found. Do not invent `npm run lint`
or claim lint passed; use the existing translation checks, tests, and build.
Vite 8 requires a compatible Node release (20.19+ or 22.12+); check current
package engine requirements before choosing a runtime.

See [skills/testing.md](skills/testing.md) and [skills/docker.md](skills/docker.md).
Do not start the app against the user's live database just to verify a code edit.

## Conventions

- Match neighboring JavaScript: ES module imports, functional components/hooks,
  two-space indentation, single quotes, and generally no semicolons. Use `.jsx`
  for components and the existing CSS/Tailwind semantic tokens.
- Match Python's existing four-space indentation and API/service separation.
  Keep business logic in services and use existing schemas/models.
- Use existing React Query/API helpers and translation conventions. Add or
  update translations when introducing user-facing copy.
- Preserve accessibility, responsive layouts, and all selectable styles.
- **Searchable multi-checkbox lists**: Whenever a UI introduces a multi-checkbox
  option list that can have 6 or more options, wrap it in
  [SearchableCheckboxList.jsx](../build/frontend/src/components/ui/SearchableCheckboxList.jsx)
  so a search bar, clear button, and selected count appear automatically at 6+
  options while preserving checked state across searches.
- Before implementing new UI, consult the [design reference](../build/docs/design-reference.html)
  and record the selected reference IDs, role and style in the plan/PR notes.
  The catalog is a reference, not permission to copy a second implementation.
- **Keep the design reference current for UI changes, and limit screenshot regeneration to meaningful visual changes.**
  For UI/design changes that alter markup, components, states, role visibility,
  or styles/tokens, update the relevant page/demo/fixture and run
  `npm run design:generate` + `npm run design:check` + `npm run test:design`
  (and `npm run demo:build` if the Live Demo changed). **Only regenerate PNG
  screenshots** when adding a new page/tool, making a major visual/layout change,
  or explicitly asked — use `npm run docs:screenshots -- --only=<name1,name2>`
  to recapture just the affected views (a `<0.5%` pixel-diff guard automatically
  skips subpixel noise). `npm run docs:screenshots:check` (run by `npm test`)
  verifies `design:check` plus PNG integrity and `README.md` links without
  forcing full screenshot recaptures on minor edits. Preserve IDs and
  role-comparison position.
- Place tests beside frontend source or in existing browser/backend test
  directories. Prefer focused regression coverage over broad unrelated changes.
- Document schema evolution explicitly; see [skills/database.md](skills/database.md).
  Do not assume the Alembic dependency means an initialized migration workflow.
- **Temporary agent documents (`build/tmp/`):** Put temporary interview/question
  sheets, draft design notes, and scratch markdown files in `build/tmp/`.
  Everything inside `build/tmp/` is git-ignored; never commit files from it or
  force-add it to Git.
- Do not add duplicate root `src/`, `tests/`, `public/`, or migration folders
  without a concrete need.

## DO NOT TOUCH without explicit task authorization

- Runtime [data/](../data/), [db/](../db/), [backups/](../backups/), including auth keys,
  uploads, image caches, sync locks, database files, WAL/SHM sidecars and dumps.
- Real `.env*` files anywhere. Placeholder-only `.env.example` / `.env.sample`
  files are the only exception; never copy live credentials into documentation.
- Local `docker-compose.override.yml`, `compose.override.yml`, and `*.local.yml`.
- The pre-existing staged/unstaged application diff. Do not discard, restage,
  reformat wholesale, or change unrelated application files.
- Database volumes/schemas: no resets, `docker compose down -v`, live migrations,
  repair scripts, or database deletion without explicit authorization.

## Scanner and contact invariants

- Local image-hash catalogue scope follows `tcgdex_sync_languages` in Data & Sync,
  never catalogue display languages/pins. Derived hashes live in
  `data/image-hash-index/catalogue.sqlite3` (never modifying card images), update
  automatically when card/variant images or overrides change, and return ranked
  candidates above the configured match % for manual review.
- Quick Scan recognizes one card, pauses on the result, and resumes the same
  stream when dismissed; never auto-add. Batch Scan is a list of one-card photos;
  retakes replace and re-search only the selected unresolved terminal item.
- Keep camera cleanup, cancellation, ownership checks and upload limits intact.
  See [scanner documentation](../build/docs/scanner-providers.md).
- Personal contact values belong only in runtime settings, empty/hidden by
  default. Never commit real contacts, databases or contact-filled screenshots.
  A Discord numeric user ID can open a profile; usernames remain copyable.

## Git safety

- A `.gitignore` does not untrack files already in the index. Runtime data and a
  real environment file were already staged when this guide was added.
- Never run `git add -A`. Inspect status and stage only explicitly reviewed
  paths for the current task; keep unrelated changes intact.
- Do not run `git rm --cached`, reset, clean, delete, or rewrite history without
  approval of the concrete paths/action. This bootstrap does not authorize them.
- Keep `build/`, the base Compose file(s), the source-build overlay, and safe
  environment examples trackable. Generated `dist/` and test reports stay ignored.
- Before any commit, inspect the actual index: a normal commit includes every
  staged file, not just the current task's contributor documents. Do not rely on
  historical audit counts to establish what is safe to commit.

# PokeVault

For the short introduction, build/run commands and UI screenshots, start with the
[repository README](../README.md). This page contains the detailed operating guide.

![Version](https://img.shields.io/badge/version-v2.2.0-red)

A self-hosted Pokemon card checklist app with official set Collections, custom
Binders, and Decks. The website is English-only; card languages remain
multilingual. Guests can browse official Collections and Binders that the
administrator makes visible with the eye button. Binders start hidden; changes
require the single administrator account.

Binder and Collection share dialogs include a scannable QR code and PNG download
alongside the copied link, preserving the selected filters and existing access
rules. QR codes are generated in the browser.

Collections, Binders, and Decks include **Generate proxies** for printable PDFs:
choose the supplied minimal placeholder style or full card artwork, then select
missing cards, all cards, owned cards, or the current filtered view. Uploaded
image corrections are included. A4/Letter paper, copy quantities, and print sizes
are configurable. This feature needs no database migration; see
[Printable Proxies](docs/CARD_LISTS.md#printable-proxies).

Pokédex proxy exports require one generation and support owned, missing, or all
entries in that language. Every proxy has a page-by-page, enlargeable preview.
Pokémon artwork is used when no preferred card is selected; artwork downloads
persist in `data/pokedex-images/`. See the [Pokédex guide](docs/POKEDEX.md).

Built-in Pokédex artwork loads without an API authorization header, so ordinary
browser image requests work even when no preferred card is selected. Pokédex
preferences and edits still require administrator login. Existing databases and
cached images need no migration or reset.

One Docker container runs nginx and the backend with SQLite. The web interface
and API share port **3000** by default. The database is a file in a configurable
host folder beside Compose, not a database server inside the container.

> This revision targets a fresh database. No migration of an existing database or
> previously frozen variant definitions is included. Back up existing data and
> request migration work before reusing it. Do not delete database volumes as an
> upgrade shortcut.

The guest Binder visibility update reuses the existing `binders.is_public`
column and needs no schema migration for an installation already using this
checklist database. Existing data and visibility settings are preserved. Keep
the database directory and `.env` when replacing application files, then rebuild
with `docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build`. See [Guest Binder Visibility](docs/CARD_LISTS.md#guest-binder-visibility).

Analytics previews three newly detected set names with an **… X more** control.
Binders and Decks offer creation-date, name, progress, and value sorting on their
overviews, plus release-date, card-number, and name sorting inside each list.
These display changes reuse existing database fields and need no migration.

Card prices are highlighted in green throughout Binders, Decks, Collections, and
Card Search. Card grids keep equal tile heights; long variant names are truncated
with their full text available on hover. Settings hides the Price Type selector,
requires two confirmations before deleting private card photos, and identifies
this custom fork alongside the original source and TCGCollector data links.

## Requirements

- Docker Engine with Docker Compose v2, or Docker Desktop using Linux containers.
- Run Docker commands beside the root `docker-compose.yml` (the parent of this
  README's `build` folder). Source files are needed only to build/update the image.
- Internet access from the container to `www.tcgcollector.com` and `static.tcgcollector.com`.

Python, Node.js, and PostgreSQL do not need to be installed on the host for the
Docker build. The root Compose file runs the installed `pokevault:local`
image without source files. Add the optional build overlay to compile the source
in `build/`; no published application image is pulled.

The Compose project, container, and local image are `pokevault`, `pokevault`,
and `pokevault:local`. Set `COMPOSE_PROJECT_NAME=pokevault` in the existing
root environment file. See [the one-time Docker rename](docs/DEPLOYMENT.md#moving-an-existing-docker-installation-to-pokevault)
when updating a container that still has the previous name. Existing SQLite
files are reopened automatically without resetting the database.

## 1. Configure the App

Create `.env` from the example only if you do not already have one.

Windows PowerShell:

```powershell
if (-not (Test-Path .env)) { Copy-Item build/.env.example .env }
```

Linux/macOS shell:

```sh
test -f .env || cp build/.env.example .env
```

Set these values in `.env`. Leave `ADMIN_PASSWORD` blank to choose the password
in the browser on first startup:

```dotenv
DB_FOLDER=./db
ADMIN_USERNAME=admin
ADMIN_PASSWORD=
TCGDEX_SYNC_LANGUAGES=en
FRONTEND_PORT=3000
```

Keep `.env` private and do not commit real passwords. Leave `JWT_SECRET_KEY`
blank to generate and retain the signing key in the authentication-data mount.
For an unattended installation, an explicit `ADMIN_PASSWORD` can preconfigure
the first administrator instead. Both paths store a salted bcrypt hash in SQLite;
the app never logs the password.

`DB_FOLDER` is the host database directory, relative to the main Compose file
unless you supply an absolute path. Its default layout is:

```text
docker-compose.yml
.env
build/                   # Source, Dockerfile, docs, tests; removable after building
  docker-compose.build.yml
  backend/
  frontend/
db/pokevault.sqlite3
backups/
data/
```

SQLite may also create `pokevault.sqlite3-wal` and
`pokevault.sqlite3-shm` while running. Keep the whole directory mounted on
a local disk, not a network share. Do not copy just the active main file as a
live backup; download a consistent snapshot from Settings instead.

The one database contains separate, related tables:

| Tables | Contents |
| --- | --- |
| `sets`, `cards` | Official multilingual card catalog. |
| `card_variants` | Official and custom card variants and variant prices. |
| `binders` | Named Collections, Binders, and Decks, distinguished by `binder_type`. |
| `checklist_entries` | Each list's independent required and owned variant quantities. |
| `users`, `settings`, `user_settings` | Administrator and application preferences. |
| `price_history`, `sync_log` | Price records and synchronization history. |
| `scan_jobs`, `scan_job_items` | Persistent background scans. |

Other domain tables keep products, trades, images, and related records separate.
Use a downloaded snapshot for inspection in a SQLite browser. Existing
PostgreSQL volumes and SQL backups are not imported, removed, or reset.

Only English cards are downloaded by default. `TCGDEX_SYNC_LANGUAGES` selects
card data, not website translations.

TCG Collector's regional catalogues map to **International** (`en`), **Japan**
(`ja`), **Korea** (`ko`), **China / Simplified Chinese** (`zh-cn`), and **Indonesia**
(`id`). Choose the regions you want in **Settings > Data & Sync > Card Download
Languages** and click **Download Selected Card Languages**, or set
`TCGDEX_SYNC_LANGUAGES=en,ja,ko,zh-cn,id` before first startup. English remains the
only default; the additional regions are optional. The setting keeps its
historical name. Other language codes remain readable in existing collections
but do not trigger downloads.

Collector uses different printing IDs from TCGdex. The import creates separate
catalogue rows; it does not migrate existing checklist entries or refresh old
TCGdex prices. Do not delete the database or volume to switch providers.

## 2. Build and Start

For slow binder creation, adding cards, or catalogue browsing, see
[database performance and maintenance](docs/DATABASE_PERFORMANCE.md). The update
batches repeated reads and adds missing lookup indexes to existing databases;
language-file splitting or resetting the database is not required.

Build the combined image and start the single `app` service:

```sh
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

After the image has built successfully, ordinary startup needs only:

```sh
docker compose up -d
```

You can then remove `build/` if you no longer want the host source. Keep the
Docker image, root Compose file, `.env`, `db/`, `data/`, and `backups/`. Restarting
or recreating the container uses the installed image. Rebuilding requires the
source again. For another Docker host, save/load the image as well as migrating
persistent data; see [deployment without source](docs/DEPLOYMENT.md#running-without-source-files).

Check startup and container health:

```sh
docker compose ps
docker compose logs --tail 100 app
```

Open <http://localhost:3000>. Substitute your configured `FRONTEND_PORT` if you
changed it. On a new database without a preconfigured password, the first-run
screen asks you to choose an administrator username and confirm a password of at
least 12 characters. It creates the account and signs you in. Setup closes as
soon as an administrator exists, including a disabled administrator; it cannot
be used to reset credentials or create a second admin.

Existing databases keep their administrator credentials and show the regular
**Admin Login**. An explicit `ADMIN_PASSWORD` preconfigures only the first admin;
changing it later does not reset an existing account. Password hashes are kept in
the existing `users.hashed_password` column; no schema migration is needed.
Changing a password in **Settings → Account**, including a required password
change, also requires matching confirmation. New passwords must contain at least
12 characters and fit within bcrypt's 72-byte UTF-8 limit.
Background sync waits for administrator setup, then queues the initial catalogue
import when there are no cards. You can also start the import below.

## 3. Fill the Database with Cards

Once the container is healthy, run this command from the repository root:

```sh
docker compose exec app python -c "from database import SessionLocal; from services.sync_jobs import enqueue; db = SessionLocal(); print(enqueue(db, 'catalogue', start=False)); db.close()"
```

This queues a catalogue check in the running application. The shared worker
starts it within a minute; follow **Settings > Data & Sync > Download progress
& controls** for the current phase, processed counts, and pending jobs. The
command uses the container's database configuration and needs no API token.

Routine price updates use batches of 24 cards and never refetch detail pages.
Missing details, image links, and variants fill in separate background slices;
complete data is not automatically replaced. Upcoming sets are checked every
six hours and gain cards when the source publishes them. Settings lets the
administrator fill missing or explicitly refetch selected fields for one set or
the entire catalogue, and cancel queued/running jobs. Owned quantities and
uploaded images are preserved. See [synchronization controls](docs/SYNC.md).

The existing database is supported unchanged. Coverage indicators distinguish
card details, catalogue image links, official variants, and checked prices;
replacing data is an explicit administrator action after reviewing the scope.

The first catalogue download and background metadata completion can still take
time. The queue persists across restarts and shares one worker so catalogue,
price, and metadata jobs do not compete. Failed connections trigger a cooldown
and queued retries; committed data remains readable. Do not delete the database
or lock files to force another sync. No schema migration or reimport is needed
for this update.

Check how many set/card rows are currently cached:

```sh
docker compose exec app python -c "from database import engine; from sqlalchemy import text; connection = engine.connect(); print(connection.execute(text('SELECT (SELECT COUNT(*) FROM sets) AS sets, (SELECT COUNT(*) FROM cards) AS cards')).mappings().one()); connection.close()"
```

You can also start a full synchronization as the administrator through
**Settings > Data & Sync**. Importing catalog data does not mark cards owned or
synchronize ownership between Collections, Binders, and Decks.

## 4. Check Container and Failed-Fetch Logs

### General Container Logs

Follow the main container's output:

```sh
docker compose logs -f --tail 200 app
```

Press `Ctrl+C` to stop following logs; the app keeps running. Full startup logs
from older versions can contain initial administrator credentials. Review and redact them before
sharing; prefer the dedicated sanitized fetch log for card-download problems.

### Structured Card-Fetch Failures

View the most recent records directly inside the container:

```sh
docker compose exec app tail -n 100 /app/data/fetch-logs/failures.jsonl
```

Follow new failures, including across log rotation:

```sh
docker compose exec app tail -n 100 -F /app/data/fetch-logs/failures.jsonl
```

The file is created when a failure is recorded. With no file yet, `tail -F` can
report that it is waiting for it to appear. The app's Fetch Logs page warns if
file storage is unavailable and only recent in-memory records are retained.

Show recent upstream **403** failures as readable JSON:

```sh
docker compose exec app python -c "import json; from services.fetch_diagnostics import read_fetch_failures; print(json.dumps(read_fetch_failures(status=403), indent=2))"
```

Copy the retained fetch-log directory from the running container to your machine:

```sh
docker cp pokevault:/app/data/fetch-logs ./fetch-logs-export
```

Compose also mounts these files directly under `./data/fetch-logs/` on the Docker
host. The current file and two rotated backups retain up to approximately
**3 MiB** in total. Records include time, source, upstream status, endpoint,
error type, diagnostic ID, and an upstream request ID when available.

The dedicated log excludes response bodies, authorization headers, URL
credentials, query strings, and fragments. Non-TCGdex image URL paths are hidden.
HTTP 200 records can still indicate invalid JSON, HTML, or invalid image data.
Logs help identify a 403; they do not bypass upstream access restrictions.

For browser access, sign in and open **Fetch Logs** from the Home header or
Settings. You can filter, search, download, and explicitly clear the records.

## 5. Run Diagnostic Tests and Save a Report

Run these commands from the repository root after building the current source
image. Logs show what happened in the running app; the checks below help
separate container, stored-database, and application-code problems.

### Quick Individual Checks

Check the running API through nginx:

```sh
docker compose exec -T app python -c "import json, urllib.request; data = json.load(urllib.request.urlopen('http://127.0.0.1/api/health', timeout=10)); assert data.get('status') == 'ok', data; print('PASS: API health through nginx')"
```

Validate the configured database's integrity, foreign keys, schema version, and
required tables/columns without changing its records:

```sh
docker compose run --rm --no-deps -T --entrypoint python app -c "from database import engine; from models import Base; from services.sqlite_database import validate_snapshot; validate_snapshot(engine.url.database, Base.metadata); print('PASS: stored SQLite integrity, foreign keys, and schema')"
```

Run the focused SQLite regression tests:

```sh
docker compose run --rm --no-deps -T --entrypoint python app -m unittest discover -s tests -p test_sqlite_database.py -v
```

The `run --rm --no-deps` checks use a temporary container without starting the
normal web server or background jobs, so they also work when `app` is restarting.
They use the already-built image, not unbuilt source edits. The regression tests
create temporary databases; they do not reset the application's database. The
stored-database check opens the configured SQLite file read-only and fails if it
is missing or incompatible; it does not initialize, migrate, or repair it.

### Generate a Combined Report

Choose the block for your host shell. Both write `diagnostic-report.txt` beside
Compose, show each check's output and exit code, and finish with an overall
summary. All checks continue even when an earlier one fails. Reports exclude
raw application logs, environment variables, and database row contents. Review
tracebacks and paths before sharing; attach only redacted logs from section 4.
An existing report with this filename is overwritten.

Windows PowerShell:

```powershell
& {
    $ErrorActionPreference = 'Continue'
    $compose = @('compose')
    $report = Join-Path $PWD 'diagnostic-report.txt'
    $results = [ordered]@{}
    $encoding = New-Object Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($report, "PokeVault diagnostics - $(Get-Date -Format o)`n", $encoding)

    function Write-Report([string]$text) {
        Write-Output $text
        [IO.File]::AppendAllText($report, $text + [Environment]::NewLine, $encoding)
    }

    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        Write-Report 'OVERALL: FAIL - Docker CLI is unavailable; no checks ran.'
        Write-Output "Report: $report"
        return
    }

    function Invoke-Diagnostic([string]$name, [string[]]$dockerArguments) {
        Write-Report "`n=== $name ==="
        & docker @dockerArguments 2>&1 | ForEach-Object { Write-Report ([string]$_) }
        $code = $LASTEXITCODE
        $results[$name] = $code
        Write-Report "EXIT_CODE=$code"
    }

    Invoke-Diagnostic 'Container status' ($compose + @('ps', '-a'))
    Invoke-Diagnostic 'API health' ($compose + @('exec', '-T', 'app', 'python', '-c', "import json, urllib.request; data = json.load(urllib.request.urlopen('http://127.0.0.1/api/health', timeout=10)); assert data.get('status') == 'ok', data; print('PASS: API health through nginx')"))
    Invoke-Diagnostic 'Stored SQLite database' ($compose + @('run', '--rm', '--no-deps', '-T', '--entrypoint', 'python', 'app', '-c', "from database import engine; from models import Base; from services.sqlite_database import validate_snapshot; validate_snapshot(engine.url.database, Base.metadata); print('PASS: stored SQLite integrity, foreign keys, and schema')"))

    foreach ($pattern in @('test_sqlite_database.py', 'test_backup.py', 'test_full_sync_guard.py', 'test_checklists.py')) {
        Invoke-Diagnostic $pattern ($compose + @('run', '--rm', '--no-deps', '-T', '--entrypoint', 'python', 'app', '-m', 'unittest', 'discover', '-s', 'tests', '-p', $pattern, '-v'))
    }

    Write-Report "`n=== SUMMARY ==="
    foreach ($entry in $results.GetEnumerator()) {
        $status = if ($entry.Value -eq 0) { 'PASS' } else { 'FAIL' }
        Write-Report "$status : $($entry.Key) (exit $($entry.Value))"
    }
    $failed = @($results.Values | Where-Object { $_ -ne 0 }).Count
    $overall = if ($failed) { 'FAIL' } else { 'PASS' }
    Write-Report "OVERALL: $overall; checks: $($results.Count); failed: $failed. See FAIL/ERROR tracebacks and skipped tests above."
    Write-Output "Report: $report"
}
```

Linux/macOS Bash, or a Docker-enabled Bash environment:

```bash
(
    compose=(docker compose)
    report=diagnostic-report.txt
    failed=0
    checks=0
    summary=""
    printf 'PokeVault diagnostics - %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" > "$report"

    run_check() {
        local name="$1" code status
        shift
        printf '\n=== %s ===\n' "$name" | tee -a "$report"
        if "$@" 2>&1 | tee -a "$report"; then
            code=0
        else
            code=$?
        fi
        checks=$((checks + 1))
        status=PASS
        if [ "$code" -ne 0 ]; then
            status=FAIL
            failed=$((failed + 1))
        fi
        printf 'EXIT_CODE=%s\n' "$code" | tee -a "$report"
        summary="${summary}${status}: ${name} (exit ${code})\n"
    }

    set -o pipefail
    run_check 'Container status' "${compose[@]}" ps -a
    run_check 'API health' "${compose[@]}" exec -T app python -c "import json, urllib.request; data = json.load(urllib.request.urlopen('http://127.0.0.1/api/health', timeout=10)); assert data.get('status') == 'ok', data; print('PASS: API health through nginx')"
    run_check 'Stored SQLite database' "${compose[@]}" run --rm --no-deps -T --entrypoint python app -c "from database import engine; from models import Base; from services.sqlite_database import validate_snapshot; validate_snapshot(engine.url.database, Base.metadata); print('PASS: stored SQLite integrity, foreign keys, and schema')"
    for pattern in test_sqlite_database.py test_backup.py test_full_sync_guard.py test_checklists.py; do
        run_check "$pattern" "${compose[@]}" run --rm --no-deps -T --entrypoint python app -m unittest discover -s tests -p "$pattern" -v
    done
    overall=PASS
    if [ "$failed" -ne 0 ]; then overall=FAIL; fi
    printf '\n=== SUMMARY ===\n%bOVERALL: %s; checks: %s; failed: %s. See FAIL/ERROR tracebacks and skipped tests above.\n' "$summary" "$overall" "$checks" "$failed" | tee -a "$report"
    printf 'Report: %s\n' "$report"
    exit "$((failed > 0))"
)
```

### Read the Results

| Check or result | What it tells you |
| --- | --- |
| Container status | Whether the service exists, is running, restarting, or unhealthy. A successful `ps` command alone does not mean the app is healthy. |
| API health | Whether the running nginx/API path responds. Failure during a restart loop is expected; check startup logs and the stored database result. |
| Stored SQLite database | Whether the actual configured database is readable and matches this image's schema. Failure is not permission to delete or reset it. |
| `test_sqlite_database.py` | Temporary-file persistence, foreign keys, schema rejection, concurrent claims, snapshots, and staged restore. |
| `test_backup.py` | Snapshot downloads, upload validation, rejected files, and staged restore behavior. |
| `test_full_sync_guard.py` | Duplicate-sync prevention and lock release after failure. |
| `test_checklists.py` | Independent checklist quantities, variants, pricing, and language-scoped searches. |
| `FAIL` / `ERROR` | The named test and following traceback identify the assertion or exception that failed. Nonzero exit codes can also mean Docker or test setup failed. |
| `skipped` / `Ran 0 tests` | Not verified, even if the command exits `0`. Missing dependencies or test files can cause this; rebuild the current source image. |

If isolated tests pass but the stored database fails, investigate its schema,
integrity, permissions, and `DB_FOLDER`. If both pass but the API fails, inspect
startup logs and container health. These checks do not prove TCGdex/scanner
availability or browser rendering; use Fetch Logs for upstream failures.

For a separate end-to-end check of the built image, run from Bash with Docker and
`curl` available:

```bash
(
    set -e -o pipefail
    docker compose -f docker-compose.yml -f build/docker-compose.build.yml build app 2>&1 | tee container-test-report.txt
    bash build/scripts/test-container.sh pokevault:local 2>&1 | tee -a container-test-report.txt
)
```

The smoke test uses its own temporary container and volumes, checks HTTP access,
checklists, snapshots, persistence, and restart-based restore, and removes only
its own resources. It does not repair or exercise your existing database. Keep
the full output, especially the first failure and final test summary; redact
any credentials from failure logs before sharing.

### Local Frontend and Configuration Tests

GitHub Actions and upstream community integrations are not included. With Node
installed, run the dependency-free deployment checks from the repository root:

```sh
node --test build/scripts/check-compose-ports.test.mjs build/scripts/deployment-layout.test.mjs build/frontend/scripts/deployment.test.mjs
```

For frontend unit and browser tests, use a supported Node/npm installation:

```sh
cd build/frontend
npm ci
npm test
npx playwright install chromium
npm run test:visual
```

These commands test local source; they do not publish or update an upstream
repository. Dependency installation still needs package-registry access. See
[local version management](docs/VERSIONING.md) for the optional version checks.

Basic card-finish effects use local CSS and the saved variant information.
Catalogue sync imports available finish/variant names; corrected card images
remain part of the SQLite database backup.

## Pokédex and Release Order

Every Binder, Deck, and Collection shows a collected-percentage bar on its
overview tile and detail page. It counts partial copies proportionally, shows
0% for empty lists, and uses 100% only when all required copies are owned. The
Home shows two card counters: **Unique cards owned**, deduplicated across lists
and finishes for each card printing/language, and **Total cards owned**, which
sums owned quantities across Collections, Binders and Decks. Guest counts include
only visible Collections and public Binders. The tracked/visible-list counter is
removed. No database migration is required.

Binder and Collection detail pages have a **Share link** button. The URL keeps
the ownership filter and card search and uses the current domain. Partially owned
entries appear in both Owned and Missing, with exact copy counts. Cards glow
green when fully owned, red when not owned, and orange when partially owned.
Sharing respects each Binder's existing guest visibility and requires no database
migration or domain configuration.

Pokédex, Card Search, and Collections display set release dates and offer newest
or oldest release order. Newest-first puts higher card numbers first within the
same set; undated sets stay last. The official Collection checklist retains its
ascending printed-number order. Pokédex matching includes regional form/promo
titles and Pokémon SP imports, and open Pokédex pages refresh during sync.

Pokédex names and form links are displayed in English in every card-language
collection, including with older saved display preferences. German secondary
names are removed. Period controls, date labels, and scanner messages also use
English. Existing multilingual card matching and database records are preserved.

The Pokédex also recognizes Collector's Full Art, GX/EX/ex, V/VMAX/VSTAR,
regional, Delta, and other Pokémon category labels, including trailing commas
in older imports. This fixes already-downloaded cards such as Stellar Crown's
Bulbasaur #143 disappearing from the Pokédex. Existing databases need no
migration or reimport: deploy/rebuild the updated application with the same
database. New imports normalize the supertype while keeping the specific
printing label as a subtype. Pokémon Tools and other Trainer/Energy cards are
excluded from Pokémon completion.

## Card Prices and Display Currency

RAW cards use TCGCollector's TCGplayer USD quotes; graded cards use PriceCharting.
The app keeps source quotes separately and converts
both sides of [SLSP's currency table](https://www.slsp.sk/sk/kurzovy-listok) and
displays their median. The administrator's currency and Devízy/Valuty choice in
Settings apply to guests too. Hover, focus, or tap prices to inspect both values
and the rate date. No database reset or schema migration is needed. Saved rates
are included in full SQLite backups and remain usable if a later refresh fails.

Japanese yen (JPY) is available using SLSP's Devízy buy/sell quotes; the bank does
not publish JPY cash rates. Whenever another currency is selected, EUR appears
beside it, including card rows, dialogs and image previews. Each amount is
converted independently from the original quote, before rounding.

The existing **Cross-language price fallback** switch applies immediately to
display and valuation. Missing native prices can use an English counterpart,
marked **EN fallback**. Turning it off shows a dash and excludes those copies
from priced totals without deleting saved quotes. Unmatched or ambiguous cards
remain unpriced. Native-language prices always take priority.

## Stop, Restart, and Rebuild

```sh
docker compose stop app
docker compose start app
docker compose up -d
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

Run only the command appropriate to the action you want. SQLite uses `DB_FOLDER`
(`./db` by default); backups, authentication keys, cached images, scan files,
and fetch logs use their existing persistent mounts. Never delete or prune old
PostgreSQL volumes as part of this switch.

Settings downloads a complete `.sqlite3` snapshot. Uploading a compatible SQLite
backup validates and stages it; restart `app` to apply it before any jobs start.
A `pre_restore_*.sqlite3` safety snapshot preserves the previous database in
`./backups`. PostgreSQL `.sql` dumps are not accepted. No automatic schema or
data migrations are performed; incompatible SQLite schemas fail with a clear
error rather than being reset.

## More Documentation

- [App and Home-screen overview](docs/APP_OVERVIEW.md)
- [Catalogue sharing, backups, image history, diagnostics, and Home contacts](docs/SETTINGS_DATA.md)
- [Collections, Binders, Decks, and variants](docs/CARD_LISTS.md)
- [Reverse holo image downloads and manual review](docs/VARIANT_IMAGES.md)
- [Local card image downloads, replacements, restoration and migration](docs/CARD_IMAGES.md)
- [Background fetching schedules and Run now controls](docs/FETCH_SCHEDULES.md)
- [TCGCollector pricing and Graded Collection](docs/PRICING_AND_GRADED.md)
- [Shopping cart, session behavior, and downloadable QR codes](docs/SHOPPING_CART.md)
- [Deployment, recovery, and container verification](docs/DEPLOYMENT.md)
- [Website versus card/scanner languages](docs/TRANSLATING.md)

November 28 update: card views support long-press multi-selection and scoped
bulk actions, with themed selection buttons and loading spinners. An offline,
backed-up startup repair fixes verified primary-expansion errors including
Moltres from Phantasmal Flames. The full live source audit can resume after
TCG Collector's HTTP 403 refusals; it has not been completed for every card.
See [selection and assignment repairs](docs/CARD_LISTS.md#selecting-multiple-cards)
and [repeatable performance checks](docs/DATABASE_PERFORMANCE.md#november-28-repeatable-view-benchmarks).

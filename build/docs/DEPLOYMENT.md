# Deployment and releases

PokeVault's application runs as **one Docker container**, with SQLite on the host. nginx
serves the built frontend and proxies `/api` to FastAPI inside that same
container. The frontend, backend and SQLite do not need separate containers.
The default Compose definition also starts a private FlareSolverr browser
helper for PriceCharting challenges.

The root Compose file runs the installed `pokevault:local` image. Its pull
policy is `never`: no published application image is used. Source and the
optional build overlay live under `build/`. Building still downloads base
images and dependencies when needed.

## Build and run this revision

The local-image change reuses the existing compatible SQLite schema. Existing
database rows are preserved, and cached images can be copied to disk without a
schema migration. Incompatible older schemas still require explicit migration
work; startup never resets them. See [Local card images](CARD_IMAGES.md).

Run commands beside the root `docker-compose.yml`, one level above this
document's `build` directory. For a new installation, copy `build/.env.example`
to `.env` if you do not already have an environment file. Set `ADMIN_USERNAME`
and leave `ADMIN_PASSWORD` blank to choose and confirm the password in the
browser on first startup. An explicit password can preconfigure the first admin
for unattended deployment.
`DB_FOLDER=./db` stores SQLite beside the main Compose file; it may instead be an
absolute local directory. No PostgreSQL credentials are needed.

```bash
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
docker compose ps
curl -fsS http://localhost:3000/api/health
```

Open `http://localhost:3000`. Set `FRONTEND_PORT` in `.env` if that host port is
already occupied. The API uses the same address under `/api`; neither port 8000
nor a database port is published. `BACKEND_PORT` is no longer used.

The main Compose service is `app`, with container name `pokevault`.
FastAPI binds only to loopback inside the container. SQLite opens
`/app/db/pokevault.sqlite3`; there is no database server process. A required
process exiting stops its sibling so the restart policy can take effect. The
health check verifies the HTTP API through nginx. Compose allows 60 seconds for
an orderly shutdown.

### PriceCharting browser helper

The `flaresolverr` service uses the pinned official
`ghcr.io/flaresolverr/flaresolverr:v3.5.2` image and publishes no host ports.
The app first uses Chrome-profile HTTP requests. Only a Cloudflare challenge
invokes the helper, with a 45-second solving limit. It closes the temporary
browser after responding and reuses only the public-site cookies and User-Agent
in memory. Failed challenges retain provider cooldowns and cached quotes.
The helper requires additional memory while its browser is running.

The normal build/start command above starts both services; no existing `.env`
changes are required. `PRICECHARTING_FLARESOLVERR_URL` defaults to
`http://flaresolverr:8191/v1` in Compose. An explicit empty value disables browser
fallback; to run only the app in that case, use `docker compose up -d app`.
For a separately managed helper, set this variable to its trusted internal API
address. Settings > Pricing shows the last browser attempt. Inspect helper
failures with `docker compose logs --tail=100 flaresolverr`.

The helper has no persistent volume and never receives your PokeVault login or
database. Keep its API private. It may still fail challenges the source refuses;
manual graded prices remain available. Rebuild/recreate the app after changing
this deployment configuration. Offline migrations should save/load the helper
image along with `pokevault:local`.

## Moving an existing Docker installation to PokeVault

The Compose project and container are named `pokevault`, and the local image is
`pokevault:local`. Set `COMPOSE_PROJECT_NAME=pokevault` in the existing root `.env`.
All host storage mounts keep their current locations beside the Compose file.
New installations use `db/pokevault.sqlite3`. When only the previous
`db/pokecollector.sqlite3` exists, the application automatically reopens that
existing file in place, including its WAL and pending restore. Cards, uploaded
images, saved carts, administrator passwords, and sync state remain in that DB.

For the one-time replacement of a container still named `pokecollector`, run
these commands on the Docker host from the deployment directory containing the
existing database and data directories:

```sh
docker compose -p pokevault -f docker-compose.yml -f build/docker-compose.build.yml build app
docker stop -t 60 pokecollector
docker rm pokecollector
docker compose -p pokevault up -d
```

Build first so the old app can keep running until the new image is ready.
The stop waits for a clean shutdown. Removing this stopped container preserves
its bind-mounted database and data directories; no volume-removal or database
reset is required. The new container is created with the PokeVault project
labels, avoiding the old fixed-name conflict. Renaming the old container alone
would keep its old Compose ownership labels.

Subsequent updates use the normal build-overlay command. Normal startup is
`docker compose up -d`, including after the source directory is removed. If the
host deployment directory was moved, carry its existing database/data directories
with it and preserve any absolute `DB_FOLDER` setting.

## Persistent storage

The whole `./data` directory is mounted at `/app/data`, including the parent
folder so its permissions can be repaired too. Existing subdirectory locations
are unchanged:

Bundled application catalogues live in `/app/static`: the National Pokédex JSON
and the bundled PriceCharting price/artwork seed files. They are part of the
Docker image, outside `/app/data`, so mounting an empty or existing host data
folder cannot hide them. They require no database migration or manual copying
into the persistent data directory. Cached images and user data remain in their
existing locations.

| Host path → container path | Contents |
| --- | --- |
| `${DB_FOLDER:-./db}:/app/db` | SQLite database, WAL/SHM sidecars, and staged restore. |
| `./backups:/app/backups` | SQLite snapshots and pre-upgrade/pre-restore backups. |
| `./data:/app/data` | Parent mount containing all application data below. |
| `./data/auth:/app/data/auth` | Persistent authentication/signing material. |
| `./data/pokedex-images:/app/data/pokedex-images` | Cached Pokedex images. |
| `./data/card-images:/app/data/card-images` | Downloaded card scans, image manifests, and mirrored corrections. |
| `./data/scan-uploads:/app/data/scan-uploads` | Queued scan uploads. |
| `./data/scan-traces:/app/data/scan-traces` | Retained scanner diagnostics. |
| `./data/fetch-logs:/app/data/fetch-logs` | Rotating sanitized upstream fetch-failure records. |

On Linux, startup repairs existing directories in these storage mounts to `0755`,
including nested folders. New directories also use `0755`; card-image cache and
Pokédex image files use `0644`. Ownership is unchanged. Authentication keys,
private scanner files and database/backup files are not made world-readable by
the repair. Symlinks are not followed. Directory and image modes are applied
explicitly, including with `umask 077`; other private files keep their defaults.

After rebuilding, permission repair can also be run explicitly:

```sh
docker compose exec -u 0 app python -m services.storage_permissions
```

These are Linux permission bits. Windows uses filesystem ACLs instead. If a
mount does not permit chmod (for example, host-enforced ACLs), startup logs the
failure and keeps running; adjust that mount's permissions on the host.

Stopping or replacing the container leaves these mounts intact. Keep the whole
database directory on a local disk with reliable file locking, not NFS/SMB.
WAL mode permits readers during writes; transactions needing row-lock semantics
are serialized with SQLite write transactions. Full sync uses a cross-process
file lock. Catalogue, prices, and metadata jobs also share one durable queue and
worker lock; queue checkpoints and policies use the existing settings table.
No schema migration is needed. See [sync controls](SYNC.md).
Multiple application replicas sharing this database are unsupported.

New installations create separate domain tables from the ORM models. Existing
SQLite schema versions and required tables/columns are validated; no automatic
schema conversion runs. Verified collection-assignment repairs make their own
backups and preserve ownership; see [set repair](COLLECTION_SET_REPAIR.md). See the table guide in [../README.md](../README.md).

Home shows a centered portfolio value and separate Collections, Binders, and
Decks subtotals. Visitors receive totals for public official Collections and
shared Binders only; visibility filtering happens on the server. Home honors
saved themes and offers the existing scraper sync to the administrator.
This presentation and summary update requires no database schema migration.

## Card Prices and Shared Currency

TCGCollector RAW and PriceCharting graded USD quotes use the buy/sell table behind
[SLSP's calculator](https://www.slsp.sk/sk/kurzovy-listok). The administrator selects
one shared currency and Devízy (default) or Valuty in Settings. Guests see the same
currency on visible cards and lists. Hover, focus, or tap prices for both bank
values and the rate date. The headline is their converted midpoint, not the ECB
reference column. Original card quotes keep their source currency.

JPY is included using SLSP Devízy rates (no JPY Valuty quote is published).
Another selected currency is always accompanied by EUR. English price estimates
are marked **EN fallback** and obey the existing administrator fallback switch;
disabled, missing or ambiguous fallback prices display a dash. These choices
also apply to guests. Both price values expose their own buy/sell details.

The cache uses the existing SQLite settings table and travels with full backups.
Existing administrator currency preferences are read without a migration. Saved
rates remain available during outages; no previous rate means conversion is
explicitly unavailable. The backend needs HTTPS access to `api.slsp.sk`.
Browsers continue to call only the same-origin application API.

## Quick Fetch Diagnostics

Open Fetch Logs from the administrator's Home header or Settings. The dedicated
log works without turning on verbose debug logging and is available only to the
administrator. Filter by upstream status, such as 403, or search for a card ID.
Records can be refreshed, downloaded as JSONL, or explicitly cleared.

Compose sets `FETCH_LOG_PATH=/app/data/fetch-logs/failures.jsonl` and persists the
directory on the host. The log rotates at 1 MiB with two backups. Requests that
time out, fail with HTTP errors, or return invalid JSON/HTML are recorded before
ordinary error handling or image placeholders hide the cause.

The dedicated log stores no response bodies or authentication headers. URL
credentials, query strings, fragments, and non-TCGdex image paths are excluded.
Treat downloaded diagnostics as admin data despite this redaction. If the file
cannot be opened, the app retains a bounded recent in-memory view and reports
that those records will not persist across container replacement.

### TCG Collector certificate errors

`CERTIFICATE_VERIFY_FAILED` with no HTTP status means the TLS handshake failed.
The Compose image uses Debian's CA bundle for HTTPX. Rebuild the image, then
compare a verified request on the Ubuntu host and inside the running container:

```bash
sudo docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build --wait app
curl -sS -o /dev/null -w 'HTTP %{http_code}\n' https://www.tcgcollector.com/sets/intl
sudo docker compose exec -T app python -c 'import httpx; print(httpx.get("https://www.tcgcollector.com/sets/intl", timeout=25).status_code)'
```

An HTTP status, even `403`, means certificate verification passed. If both
requests fail with certificate errors, fix the upstream certificate chain or
the host's trust configuration first. If only Docker fails and your Ubuntu
host trusts an approved local CA, use a Compose override such as
`compose.ca.yaml` to share the host's CA bundle read-only:

```yaml
services:
   app:
      environment:
         SSL_CERT_FILE: /run/host-ca/ca-certificates.crt
      volumes:
         - type: bind
            source: /etc/ssl/certs/ca-certificates.crt
            target: /run/host-ca/ca-certificates.crt
            read_only: true
            bind:
               create_host_path: false
```

Apply it with `sudo docker compose -f docker-compose.yml -f compose.ca.yaml up -d --wait app`,
then repeat the probe using the same two `-f` arguments. Do not disable TLS
verification or trust a certificate downloaded from a failed handshake.

## Administrator and guest access

Home at `/` is the default page. Visitors can browse the read-only Collection
and Binders explicitly made visible by the administrator without an account.
The eye button on the administrator's Binders page controls guest visibility;
new Binders start hidden. Hidden Binder links return 404 to guests, and changing
data requires the sole administrator's login. This visibility update uses the
existing `binders.is_public` column without a schema migration or data reset.
There is no registration, user management, social ranking, or login-off mode.
Legacy extra accounts are disabled on startup without deleting their data.

On a fresh database with no explicit `ADMIN_PASSWORD`, opening the app redirects
to `/setup`. Choose a username and confirm a password of at least 12 characters
(at most 72 UTF-8 bytes). The account is created and you are signed in. The backend
stores a salted bcrypt hash in the existing `users.hashed_password` field; it
never stores the submitted password or confirmation as settings or prints them
in logs. Validation errors omit submitted credential values.

Setup is available only while no administrator exists. The absence check and
creation run in one SQLite write transaction, so concurrent requests cannot
create multiple administrators. Existing or disabled admins close public setup;
normal restarts preserve their password hashes. No schema change or database
reset is required. The setup endpoint shares login's five-attempts-per-minute
rate limit. After setup, initial catalogue sync starts if the database has no cards.

`ADMIN_USERNAME` and an explicit `ADMIN_PASSWORD` still support unattended first
startup. That path also hashes the password and does not log credentials.
The old `USER_MODE` setting cannot disable authentication.

To recover a forgotten password, run the trusted container command and answer
its password prompts directly. Substitute the current username if it was renamed:

```bash
docker compose exec app python -m scripts.set_admin_password --username admin
```

Recovery commands use the same mounted SQLite file as the application; no
database or backend port needs to be published.

The website is English-only, and a fresh configuration downloads only English
cards (`TCGDEX_SYNC_LANGUAGES=en`). The administrator can open Settings > Data &
Sync > Card Download Languages, select Japanese, Korean, Chinese Simplified
(TCG Collector's China region), or Indonesian, and click Download Selected Card Languages.
This saves the language selection before starting the catalog download.

Existing explicitly configured languages are not overwritten. The database
setting takes precedence after initial setup, so use Settings to replace an old
`en,de` selection. Deselecting a language does not delete downloaded cards or
tracked entries. These options use TCG Collector's separate International, Japan,
Korea, China, and Indonesia catalogues. Traditional Chinese is preserved in
existing records but is not advertised as a separate downloadable region.
Card-language
and scanner support remain independent of the English website interface.

## Local Application Image

The optional build overlay builds `pokevault:local` with `build/Dockerfile`, which combines
the frontend build, Python API, nginx, and SQLite support. The runtime uses
Python 3.11 Debian slim. Rebuild after source changes with
`docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build`.

Select a source revision to choose an application version, rather than setting
an image-tag environment variable. This checkout contains no release-publishing
automation and does not download published app images.

## Existing PostgreSQL installations

This revision starts a separate SQLite database, not a conversion of an old
PostgreSQL cluster. Preserve the old Compose/environment files, database volume,
and SQL backups. Stop the old application before starting this revision, and do
not use volume pruning or deletion as an upgrade step. PostgreSQL `.sql` dumps
cannot be uploaded into the SQLite restore endpoint. Data conversion requires
separately requested work and is not included.

## Live webcam scanning needs a secure context

The scanner's live webcam capture mode uses the browser `getUserMedia` API,
which browsers only grant on a secure context: HTTPS, or `http://localhost`.
An installation reached over plain HTTP on a LAN IP (the default for
`docker-compose.yml` without a reverse proxy) will show the "Use webcam"
button disabled with an explanatory tooltip — the existing device-camera
("Take photo") and gallery upload capture methods are unaffected and keep
working over plain HTTP. Put PokeVault behind a reverse proxy that
terminates TLS (see [REVERSE_PROXY_AUTH.md](REVERSE_PROXY_AUTH.md) for an
authenticating example) to enable live webcam scanning on other devices on
the network.

## Card Finish Styling

Basic card-finish effects use local CSS and the saved variant information.
Catalogue sync imports available finish and variant names, including special
foil/stamp names when published by the source. Exact reflective regions are not
encoded in ordinary card images, so generic shine is a visual approximation.
Variant-specific artwork can be corrected with the image upload controls; those
uploads remain in complete SQLite backups. No extra rendering service is needed.

## Running Without Source Files

The deployment directory contains:

```text
docker-compose.yml        # Runtime configuration; keep
.env                      # Your configuration; keep private
db/                       # SQLite files; keep
data/                     # Keys, scans, cached images, diagnostics; keep
backups/                  # SQLite safety snapshots; keep
build/                    # Source and optional build overlay; removable
```

Build once with the overlay before removing `build/`. After a successful build,
`docker compose up -d`, `docker compose down`, `docker compose restart app`, and
container recreation all use the installed image without reading that directory.
The runtime Compose file has no build configuration or source mounts. Keep the
local `pokevault:local` image; removing it requires rebuilding from source or
loading an exported image. Keeping Compose and data alone does not recreate a
missing application image.

To retain a portable image alongside your data, run:

```bash
docker image save -o data/pokevault-image.tar pokevault:local
```

For migration to another Docker host, stop the original app before copying the
complete `db/`, `data/`, and `backups/` directories, together with Compose and
`.env`. Preserve any custom `DB_FOLDER` location as well. Load the saved image on
the destination before starting:

```bash
docker image load -i data/pokevault-image.tar
docker compose up -d
```

Image export excludes runtime data. SQLite snapshots include uploaded card and
variant artwork, but filesystem data such as signing keys and queued scans needs
its separate directory copy. This layout change preserves the existing mounts
and `.env`; it does not migrate, reset, or rewrite database tables. To update
later, restore the new source to `build/` and run the build-overlay command again.

## Update

First create and retain a manual database backup:

```bash
docker compose exec app python -c "from database import engine; from services.sqlite_database import create_snapshot; print(create_snapshot(engine, '/app/backups/manual.sqlite3'))"
```

Do not continue if the snapshot fails. Database snapshots contain settings and
scanner API credentials; store them securely. The backup API includes committed
WAL data, unlike copying only a live `.sqlite3` main file.

After updating the source checkout to the desired revision, rebuild locally:

```bash
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

Confirm that the container is running and the API responds through the web port.
Replace port `3000` if `FRONTEND_PORT` is customized:

```bash
docker compose ps
curl -fsS http://localhost:3000/api/health
```

Existing PostgreSQL installations must keep their old deployment and data
separately; no conversion is performed.

Before a new application version starts, the backend also creates an automatic
SQLite snapshot in `./backups`. Startup stops when that required safety backup
fails unless `PRE_UPGRADE_BACKUP_REQUIRED=false` was explicitly selected.

## Roll back

1. Retain the current database directory and choose a compatible SQLite backup.
2. Upload it through Settings. The server validates integrity, foreign keys,
   schema version, and required tables/columns, then stages it without replacing
   the active database.
3. Restart `app`. Before starting jobs, the application snapshots the previous
   database as `pre_restore_*.sqlite3`, applies the staged backup through SQLite's
   backup API, and removes the pending file only after success.

For offline recovery, stop `app`, keep a copy of the complete database directory,
and place a compatible snapshot at
`DB_FOLDER/pokevault.pending-restore.sqlite3`. Restart the container to apply
it. Do not replace only the main file while stale WAL/SHM files remain.

Settings accepts `.sqlite3`, `.sqlite`, or `.db` backups up to 2 GiB. Restore
does not convert schemas or PostgreSQL dumps. Downloads include all tables,
including image-cache rows; scanner photos, authentication keys, and diagnostic
files retain their separate filesystem mounts and need separate backups.

## Local development images

Build/update from source using the optional overlay:

```bash
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

Use plain `docker compose` commands for all later lifecycle operations. Rebuild
when source changes; restarting an existing container alone does not rebuild it.
The component Dockerfiles remain development building blocks, but the build overlay uses
only `build/Dockerfile` and starts one application container.

## Container verification

For a browser HTTP 500, refresh the failing page and capture the application
traceback from the container:

```bash
docker compose logs --since=10m --tail=300 app
```

The administrator's Pokédex error panel shows the failed API path and HTTP status
and offers **Try again**. Include that path when reporting the failure. **Fetch
Logs** records outgoing scraper/provider failures, such as PriceCharting 403 or
Gemini 503 responses; it does not contain the Python traceback for an incoming
Pokédex request. A passing local database audit does not prove that the deployed
container has the same code, permissions, or proxy configuration.

On a Docker-enabled host, run the focused integration check after building:

```bash
docker compose -f docker-compose.yml -f build/docker-compose.build.yml build app
bash build/scripts/test-container.sh pokevault:local
```

The test uses its own temporary container and volume. It checks frontend and SPA
routes, API health through nginx, guest browsing, rejected anonymous writes,
admin login, removed account/social routes, English-only settings, database
persistence after container replacement, and clean shutdown. It removes only its
own test resources. It also checks that removed community endpoints return 404.

Do not treat shell syntax and configuration checks as a substitute for this
runtime check. Docker must be available to verify the image and persistence
behavior end to end.

## Local Verification

The GitHub workflow directory and workflow-only scripts/tests have been removed.
Application tests and the container smoke script remain runnable locally. Follow
the diagnostic and local-test commands in [../README.md](../README.md), and use
[VERSIONING.md](VERSIONING.md) for optional manual version management. Nothing
pushes source, opens pull requests, or publishes images automatically.


## Persistent application debug logs

Fetch Logs JSONL contains failed HTTP requests only. With Debug mode enabled,
application API timings, sync phases and feature diagnostics are written to
`data/logs/pokevault-debug.log` (inside Docker: `/app/data/logs/pokevault-debug.log`).
The log rotates at 2 MiB with three retained files. The updated Compose mounts
this path through `data/`, so it survives container recreation. Earlier builds
used `/app/debug/pokevault-debug.log` inside the container; download that log
before replacing an old container if it is still needed.

Fetch Logs now includes **Download application debug log** as well as JSONL
failure download. Settings retains its original debug-log download. Docker
stdout and the separate browser-helper container are available with:

```sh
docker compose logs --since=24h --tail=2000 app flaresolverr
```

No Docker socket is mounted into the app. The app cannot download the helper's
Docker stdout through its application-log endpoint.

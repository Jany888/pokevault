<p align="center">
  <a href="../README.md">📖 Overview</a>
  &nbsp;|&nbsp;
  <a href="FEATURES.md">✨ Features &amp; Screenshots</a>
  &nbsp;|&nbsp;
  <strong>🛠️ Install, Build &amp; Database</strong>
  &nbsp;|&nbsp;
  <a href="SELF_HOSTING.md">🌐 Self-Hosting &amp; Sharing</a>
  &nbsp;|&nbsp;
  <a href="FAQ.md">❓ FAQ &amp; Troubleshooting</a>
  &nbsp;|&nbsp;
  <a href="https://jany888.github.io/pokevault/">🚀 Live Demo ↗</a>
</p>

# Installation, Build & Card Database

PokeVault runs in a single Docker container (nginx + FastAPI + SQLite) alongside an optional FlareSolverr helper container. You do **not** need Python, Node.js, or a separate database server installed on the host.

---

## Prerequisites

- **Docker Engine** with **Docker Compose v2** (on Windows/macOS: Docker Desktop using Linux containers)
- Outbound internet access from the container for syncing sets, prices, artwork, and tracked Cardmarket shops

---

## 1. Clone & Configure `.env`

Run all Docker commands from the repository root (the folder containing `docker-compose.yml`).

Create `.env` from `build/.env.example` **only if you do not already have one**:

**Linux / macOS:**
```sh
test -f .env || cp build/.env.example .env
```

**Windows PowerShell:**
```powershell
if (-not (Test-Path .env)) { Copy-Item build/.env.example .env }
```

Review the key settings in `.env`:

```dotenv
DB_FOLDER=./db
ADMIN_USERNAME=admin
ADMIN_PASSWORD=
TCGDEX_SYNC_LANGUAGES=en
FRONTEND_PORT=3000
```

- Leave `ADMIN_PASSWORD` blank to set your password in the browser during first-run setup.
- Keep `.env`, `./db`, `./data`, and `./backups` private — never commit them to Git.

---

## 2. Build & Start PokeVault

Build the local image from `build/` and start the stack:

```sh
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

Then open **<http://localhost:3000>** (or your configured `FRONTEND_PORT`).

### Everyday Docker Commands

| Task | Command |
| --- | --- |
| Start after the image is already built | `docker compose up -d` |
| Rebuild after pulling updates | `docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build` |
| Stop without deleting data | `docker compose stop` |
| View live container logs | `docker compose logs -f pokevault` |

---

## 3. Populating the Card Database

You have **two ways** to fill the Pokémon card database:

### Option A — Download the Pre-Built Card Database (Recommended)

> **Pre-built card database in Releases:** A pre-populated Pokémon card database will be published as an asset in **[GitHub Releases](https://github.com/Jany888/pokevault/releases)** so you do not have to wait for an initial full catalogue sync.

Once downloaded from the latest release:

1. Stop PokeVault if it is currently running (`docker compose stop`).
2. Extract the release database file into your configured `DB_FOLDER` (default `./db/`, matching the SQLite filename configured in `.env` — typically `pokevault.db`).
   - If you already have an existing database with your personal collection, make a backup first before replacing anything!
3. Start PokeVault (`docker compose up -d`). Existing compatible schemas upgrade automatically on startup after taking a pre-upgrade safety backup.
4. *(Optional)* Open **Settings → Data & Sync** to fetch only the newest sets, prices, or additional card languages.

> **For maintainers — building a sanitized release database:** Use `build/scripts/export-release-db.py` to produce a privacy-safe `pokevault-catalogue.db.gz` (+ `.sha256` checksum) containing only allowlisted catalogue tables (sets, official cards, Pokédex metadata, official variants, price history, and catalogue images) with zero users, passwords, API keys, contacts, binders, collections, trades, or private shops:
>
> ```sh
> python build/scripts/export-release-db.py --input path/to/pokevault.sqlite3 --output pokevault-catalogue.db.gz --include-corrected-art
> python build/scripts/export-release-db.py --verify-only pokevault-catalogue.db.gz
> ```

### Option B — Fill the Database from Scratch via Sync

If you prefer to build the catalogue directly from scratch:

1. Sign in as administrator and open **Settings → Data & Sync**.
2. Choose your desired **Card Languages** (e.g. English, Japanese, German, French, etc.) and save.
3. Click **Sync Catalogue / Download selected languages** to download official sets and card metadata.
4. Click **Sync Prices** to pull Cardmarket / TCGPlayer / PriceCharting pricing.
5. *(Optional)* Open **Settings → Schedules** to enable automatic daily refreshes for catalogue updates, prices, and tracked Cardmarket shops.
6. *(Optional)* Open **Settings → Card Images** to warm local card image caches or upload custom variant corrections.

---

## 4. Optional: FlareSolverr (Cardmarket Shops & PriceCharting)

The root `docker-compose.yml` includes a `flaresolverr` service used as a bounded fallback when Cardmarket or PriceCharting presents a Cloudflare challenge during scheduled or manual shop refreshes.

- Ensure `CARDMARKET_FLARESOLVERR_URL` / `PRICECHARTING_FLARESOLVERR_URL` in `.env` points to `http://flaresolverr:8191/v1` (the Compose service name).
- When running `docker compose up -d`, both `pokevault` and `flaresolverr` start together automatically.

---

## 5. Updating & Backups

- **Before upgrading:** Create a backup from **Settings → Data & Sync** (or copy your `./db` directory while stopped).
- **To update:** Pull the latest repository changes, keep your existing `.env` and `./db` folder intact, and run:
  ```sh
  docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
  ```
- Compatible SQLite schema upgrades (e.g. adding external shops tables or columns) run transactionally on startup after creating a pre-upgrade backup.

For deeper operational details and legacy upgrade notes, see [build/README.md](../build/README.md) and [build/docs/DEPLOYMENT.md](../build/docs/DEPLOYMENT.md).

---

<p align="center">
  Want to share your collection publicly? Continue to <strong><a href="SELF_HOSTING.md">🌐 Self-Hosting &amp; Sharing →</a></strong>
</p>

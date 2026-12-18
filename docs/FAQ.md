<p align="center">
  <a href="../README.md">📖 Overview</a>
  &nbsp;|&nbsp;
  <a href="FEATURES.md">✨ Features &amp; Screenshots</a>
  &nbsp;|&nbsp;
  <a href="INSTALL.md">🛠️ Install, Build &amp; Database</a>
  &nbsp;|&nbsp;
  <a href="SELF_HOSTING.md">🌐 Self-Hosting &amp; Sharing</a>
  &nbsp;|&nbsp;
  <strong>❓ FAQ &amp; Troubleshooting</strong>
  &nbsp;|&nbsp;
  <a href="https://jany888.github.io/pokevault/">🚀 Live Demo ↗</a>
</p>

# FAQ & Troubleshooting

---

## Installation & Startup

### Port `3000` is already in use
Change `FRONTEND_PORT` in your root `.env` (for example `FRONTEND_PORT=3080`) and restart:
```sh
docker compose up -d
```

### Where is my data stored? Can I safely rebuild the container?
Yes. Your SQLite database, uploaded card images, and backups live on the host machine inside the folders mounted by `docker-compose.yml` (default `./db`, `./data`, `./backups`). Stopping or rebuilding the container does **not** erase your collection.

### I forgot my administrator password
Check [build/README.md](../build/README.md) or run the password reset script inside the container, or set a fresh temporary `ADMIN_PASSWORD` only during initial setup (existing hashes are preserved across normal restarts so passwords aren't accidentally overwritten).

---

## Card Database & Syncing

### Do I have to sync the entire card catalogue from scratch?
No — a **pre-built Pokémon card database will be provided in [GitHub Releases](https://github.com/Jany888/pokevault/releases)**. You can download it and place it in your `DB_FOLDER` (`./db`), or sync from scratch anytime in **Settings → Data & Sync**. See [🛠️ Install, Build & Database](INSTALL.md#3-populating-the-card-database).

### Why do some cards show no price or fall back to a placeholder image?
- Newly released sets or obscure promo variants may not yet have Cardmarket / TCGPlayer / PriceCharting entries.
- You can enable cross-language price or image fallbacks in **Settings → General / Pricing**, or upload your own corrected scan for any card or specific variant (e.g. Reverse Holo, Poké Ball, Stamped) in **Settings → Card Images**.

---

## Cardmarket Shops & FlareSolverr

### Shop refresh failed with `Cloudflare challenge failed (HTTP 403)`
Cardmarket occasionally protects seller offer pages with Cloudflare. Make sure:
1. The `flaresolverr` container is running (`docker compose ps`).
2. Your `.env` sets `CARDMARKET_FLARESOLVERR_URL=http://flaresolverr:8191/v1` (or `PRICECHARTING_FLARESOLVERR_URL`).
3. Check **Fetch Logs** in the admin menu for detailed failure codes, then retry the shop refresh.

### A shop is inactive or on vacation — can I stop refreshing it without losing its history?
Yes. Open the shop's edit modal in **Tools → Shops** and enable **Hide shop**. Hidden shops are automatically skipped by scheduled refreshes and hidden from availability badges while preserving their stored offer data.

---

## Proxy Generator

### Why did a card show a "No scan" badge or minimal text template?
That card or variant does not currently have a cached or uploaded artwork scan in the database. In Step 2 of **Tools → Proxy Generator**, cards without artwork are flagged with a **No scan** badge (and summarized before PDF generation) so you can exclude them or upload a scan before printing.

### How do I save my proxy list across devices?
Your active proxy sheet and print layout settings persist automatically in your browser's `localStorage`. To save a permanent backup or move it to another device, click **Export decklist** in Step 2 (**Copy** or **Download `.txt`** with variant tags enabled) and reload it anytime via **Paste Decklist → Upload `.txt`**.

---

## Live Demo

### Does the GitHub Pages Live Demo save my data or connect to a server?
No. The **[Live Demo](https://jany888.github.io/pokevault/)** runs 100% client-side in your browser using offline mock data and never sends requests to any backend server. Click **Reset** in the demo bar (or reload the page) to restore the default demo state.

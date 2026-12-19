<h1 align="center">PokeVault</h1>

<p align="center">
  A self-hosted Pokémon card collection manager for <strong>Official Sets, Binders, 3D Binder Planning, Decks, Graded Slabs, Pokédex, Cardmarket Shops, Saved Views, and Printable Proxies</strong>.
</p>

<p align="center">
  <a href="https://jany888.github.io/pokevault/"><img src="https://img.shields.io/badge/Live_Demo-Launch_Interactive_App-e3000b?style=for-the-badge" alt="Launch Live Interactive Demo" /></a>
  &nbsp;
  <a href="https://github.com/Jany888/pokevault/releases"><img src="https://img.shields.io/badge/Releases-Card_Database_%26_Updates-2563eb?style=for-the-badge" alt="GitHub Releases and Card Database" /></a>
</p>

<p align="center">
  <strong>📖 Overview</strong>
  &nbsp;|&nbsp;
  <a href="docs/FEATURES.md">✨ Features &amp; Screenshots</a>
  &nbsp;|&nbsp;
  <a href="docs/INSTALL.md">🛠️ Install, Build &amp; Database</a>
  &nbsp;|&nbsp;
  <a href="docs/SELF_HOSTING.md">🌐 Self-Hosting &amp; Sharing</a>
  &nbsp;|&nbsp;
  <a href="docs/FAQ.md">❓ FAQ &amp; Troubleshooting</a>
</p>

---

## Try the Live Demo

Explore the real PokeVault interface directly in your browser with offline mock data — no installation or server needed:

👉 **[Open the Interactive Live Demo](https://jany888.github.io/pokevault/)**

In the demo top bar you can switch between **Admin** and **Guest** views, test all **9 themes**, flip through the **3D Binder Planner**, browse **Cardmarket Shops**, build a printable sheet in the **Proxy Generator**, or try the virtual **Quick Card Scanner**. All changes stay in memory and reset on reload.

---

## What PokeVault Does

- **One administrator, optional public guest browsing:** Manage your private collection, prices, trades, and decks as admin, while sharing published official collections, selected binders, graded showcases, saved views, shopping carts, tracked shops, and the Proxy Generator with guests.
- **Full card & set tracking:** Multilingual card catalogue, official set checklists (Normal, Holo, Reverse Holo, Poké Ball / Master Ball, Stamped & custom variants), portfolio valuation, and a Generation 1–9 **Pokédex**.
- **3D Binder Planner:** Lay out physical 2×2 to 4×4 binders page-by-page with realistic flipbook spreads, custom cover artwork, and owned/missing indicators.
- **Tools built for collectors & players:**
  - **External Cardmarket Shops:** Track seller inventories on a daily schedule, spot newly added singles, compare prices across shops, and see green store availability badges beside your own spare-copy `!` hints.
  - **Public Proxy Generator (`/proxies`):** Build printable A4/Letter proxy PDFs from official sets, card search, saved views, shopping cart, or pasted/uploaded Pokémon TCG Live & Limitless decklists — with per-card copy counts, filtering/excluding, and decklist export.
  - **Public Card Scanner (`/scanner` & top bar icon):** Scan physical cards via live camera or photo upload using the free local Image Hash engine (never exposing paid AI keys) to check prices, public shop availability, Shopping Cart, and Proxy Generator.
  - **Public Binder / Page Planner (`/binder-planner`):** Plan 2×2 to 4×4 binder spreads in 3D or 2D Flat mode with browser-local artwork framing, PDF/PNG/Proxy/Cart exports, and `.pokevault-binder.json` backup/import — zero server storage for guests.
  - **Public Trade Value Calculator (`/trade-calculator`):** Compare two-sided trades with Cardmarket condition multipliers, Vendor Trade-In %, Search/Scan/Paste/Cart/Custom/Cash inputs, PNG receipts, and stateless QR share links — zero server storage for guests.
  - **Public Binder Logo & Spine Generator (`/logo-generator`):** Design Pokémon-themed front cover emblems and exact-millimeter binder spine labels with curated offline display fonts (plus browser-local `.ttf`/`.otf`/`.woff2` font loading), dual borders, 3D extrusion/shadows, Official Set quick-fill, 300-DPI PNG/SVG/A4-or-Letter PDF with cut guides, Batch Spine Print Sheets, and 1-click Binder Planner cover handoff — zero server storage for guests.
- **Multi-filter Saved Views & Shopping Cart:** Combine OR/AND/Exclude filters across sets, binders, rarities, conditions, and shop prices, with by-shop shipping breakdown and QR-shareable shopping carts.
- **Self-hosted & lightweight:** Runs in a single Docker container (React + FastAPI + SQLite) with 9 selectable themes. A **pre-built card database will be provided in [GitHub Releases](https://github.com/Jany888/pokevault/releases)** so you can get started quickly without waiting for an initial full sync.

---

## Highlights & Screenshots

> Screenshots below are captured automatically from the real UI components using **offline demo data** (default theme). See the full 25-screen tour in **[✨ Features & Screenshots](docs/FEATURES.md)**.

### Home — Admin vs. Guest View

| Admin View | Public Guest View |
| --- | --- |
| ![PokeVault Home Admin: portfolio totals and full navigation tiles](build/docs/images/homepage.png) | ![PokeVault Home Guest: public portfolio totals and shared tiles](build/docs/images/homepage-guest.png) |

### Collection Management, Tools & Settings

| Binders | 3D Binder Planner |
| --- | --- |
| ![Binder overview with progress, values and visibility controls](build/docs/images/binders.png) | ![3D Binder Planner flipbook view](build/docs/images/binder-planner.png) |

| Cardmarket Shops | Public Proxy Generator |
| --- | --- |
| ![Tracked Cardmarket shops with favourites and new offer badges](build/docs/images/shops.png) | ![Standalone Proxy Generator with card search, filter/exclude queue, and live print preview](build/docs/images/proxies.png) |

| Public Card Scanner | Settings & 9 Themes |
| --- | --- |
| ![Public Card Scanner with live camera, upload, prices and proxy actions](build/docs/images/card-scanner.png) | ![Settings with theme choices and appearance controls](build/docs/images/settings.png) |

| Public Binder / Page Planner (2D & 3D) | Trade Value Calculator |
| --- | --- |
| ![Public Binder / Page Planner with 2D flat spread and local browser storage](build/docs/images/public-binder-planner.png) | ![Trade Value Calculator with fairness meter and vendor trade-in mode](build/docs/images/trade-calculator.png) |

| Binder Logo & Spine Generator |
| --- |
| ![Binder Logo & Spine Generator with Pokémon-theme display fonts, dual borders, and exact-mm print export](build/docs/images/logo-generator.png) |

👉 **[Browse all 25 feature screenshots →](docs/FEATURES.md)**

---

## Quick Start

Requires **Docker with Compose v2** (Docker Desktop: Linux containers). Run from the repository root:

```sh
# 1. Create .env (only if you do not already have one)
cp build/.env.example .env

# 2. Build and start PokeVault on http://localhost:3000
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

- **Pre-built Card Database:** Download the ready-made Pokémon card database archive from **[GitHub Releases](https://github.com/Jany888/pokevault/releases)** (once published) or populate it directly from **Settings → Data & Sync**.
- Full build, database, upgrade, and FlareSolverr instructions are in **[🛠️ Install, Build & Database](docs/INSTALL.md)**.

---

## More Documentation

- **[✨ Features & Screenshots](docs/FEATURES.md)** — Complete visual walkthrough of all 21 screens
- **[🛠️ Install, Build & Database](docs/INSTALL.md)** — Docker build commands, pre-built database from Releases, syncing & backups
- **[🌐 Self-Hosting & Sharing](docs/SELF_HOSTING.md)** — Reverse proxy, HTTPS, and public guest access
- **[❓ FAQ & Troubleshooting](docs/FAQ.md)** — Common issues, password reset, and FlareSolverr tips
- **[Detailed operating guide](build/README.md)** · **[Architecture](build/docs/ARCHITECTURE.md)** · **[Current version](build/VERSION)** · **[AI contributor guide](AGENTS.md)**
- For component-level UI inspection across all 9 themes, open [the offline UI design reference](build/docs/design-reference.html) locally in a browser.

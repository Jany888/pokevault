<p align="center">
  <a href="../README.md">📖 Overview</a>
  &nbsp;|&nbsp;
  <strong>✨ Features &amp; Screenshots</strong>
  &nbsp;|&nbsp;
  <a href="INSTALL.md">🛠️ Install, Build &amp; Database</a>
  &nbsp;|&nbsp;
  <a href="SELF_HOSTING.md">🌐 Self-Hosting &amp; Sharing</a>
  &nbsp;|&nbsp;
  <a href="FAQ.md">❓ FAQ &amp; Troubleshooting</a>
  &nbsp;|&nbsp;
  <a href="https://jany888.github.io/pokevault/">🚀 Live Demo ↗</a>
</p>

# Features & Screenshots

Every image below is generated automatically from PokeVault's real React components using **offline demo data** (default theme). Try every view interactively in the **[Live Demo](https://jany888.github.io/pokevault/)**.

---

## Home — Admin vs. Guest View

PokeVault separates administrator collection management from public guest browsing. Guests only see official collections, published binders/graded lists, published saved views, public shops, and public tools like the Proxy Generator and Card Scanner.

| Admin Home | Guest Home |
| --- | --- |
| ![Admin Home overview](../build/docs/images/homepage.png) | ![Guest Home overview](../build/docs/images/homepage-guest.png) |

---

## Collections, Binders, Decks & Slabs

Track official multilingual sets, custom binders with guest visibility toggles, playable decks, graded slabs, and custom card variants.

| Official Sets / Collections | Binders Overview |
| --- | --- |
| ![Official Sets overview](../build/docs/images/collections.png) | ![Binders overview](../build/docs/images/binders.png) |

| Binder / Collection Detail | 3D Binder Planner |
| --- | --- |
| ![Binder detail with ownership borders and availability hints](../build/docs/images/binder-detail.png) | ![3D Binder Planner flipbook](../build/docs/images/binder-planner.png) |

| Decks Overview | Graded Collection |
| --- | --- |
| ![Decks overview](../build/docs/images/decks.png) | ![Graded slabs collection](../build/docs/images/graded.png) |

| Custom Entries | Add Cards Picker |
| --- | --- |
| ![Custom card variants manager](../build/docs/images/custom-entries.png) | ![Add Cards catalogue picker window](../build/docs/images/add-cards.png) |

---

## Tools — Shops, Proxy Generator, Card Scanner, Binder Planner & Trade Calculator

Under **Tools** on the Home screen, track external Cardmarket seller inventories, generate printable proxy sheets, scan physical cards, plan binders locally in 3D or 2D, and compare trades with zero server persistence for guests. Every public tool can be toggled on or off by the admin in **Settings → General → Public Tools**.

| Shops Overview | Single Shop Inventory |
| --- | --- |
| ![Tracked Cardmarket shops overview](../build/docs/images/shops.png) | ![Single shop offers with condition scale, new badges, and filters](../build/docs/images/shop-detail.png) |

### Standalone Public Proxy Generator (`/proxies`)

Accessible to both public guests and admins: load cards from Official Sets (all variants including Reverse Holos), Card Search, Saved Views, Shopping Cart, or pasted/uploaded `.txt` PTCGL/Limitless decklists, filter/exclude/sort cards, adjust copies, export decklists, preview pages, and download print-ready A4/Letter PDFs.

![Standalone Proxy Generator](../build/docs/images/proxies.png)

### Public Card Scanner (`/scanner` & Top Bar Icon)

Available to guests and admins from **Tools → Card Scanner** or the top header scanner icon (can be toggled on/off in **Settings → Scanner**). Runs strictly on the free local **Image Hash** engine (never exposes paid AI API keys, rate-limited at 20 scans/min) with live camera capture, photo upload with manual **Crop & Rotate** framing (to remove glare or busy backgrounds), an optional **Set filter hint** for faster booster-pack matching, session scan history, and one-click **Details & prices**, **Add to cart**, and **Add to proxies** actions.

![Public Card Scanner](../build/docs/images/card-scanner.png)

### Public Binder / Page Planner (`/binder-planner`) & Trade Value Calculator (`/trade-calculator`)

Both tools run **100% locally in the visitor's browser** (`IndexedDB` / `localStorage`) with zero server database writes and zero server file uploads. Plan 2×2 to 4×4 binder spreads in **3D Book** or **2D Flat** mode (also available in admin Binder Planners), frame local artwork, and export/import `.pokevault-binder.json`, spread PNGs, or 300-DPI artwork PDFs. Compare two-sided trades with editable condition %, Vendor Trade-In %, camera/photo scanning, PNG receipts, and stateless QR share links.

| Public Binder / Page Planner | Trade Value Calculator |
| --- | --- |
| ![Public Binder / Page Planner in 2D Flat mode](../build/docs/images/public-binder-planner.png) | ![Trade Value Calculator with fairness meter and vendor trade-in mode](../build/docs/images/trade-calculator.png) |

### Binder Logo & Spine Label Generator (`/logo-generator`)

Design Pokémon-themed **Front Cover Emblems** and exact-millimeter **Binder Spine Labels** (Vault X / Ultra PRO 4/9/12-pocket, 3-Ring 1.5"/2"/3", or custom `W × H mm`) strictly in your browser with zero server writes. Features 7 bundled offline display fonts plus local `.ttf`/`.otf`/`.woff2` loading, 14 signature & Energy-type presets, Official Set quick-fill & set symbols, dual rounded borders, 3D extrusion/drop shadows, Batch Spine Print Sheets (A4 / US Letter PDF with cut lines & long-spine Fit/Split handling), 300-DPI Transparent PNG, SVG export, `.pokevault-logo.json` save/load, and 1-click **"Use as Binder Cover"** handoff into Binder Planner!

| Binder Logo & Spine Generator (`/logo-generator`) |
| --- |
| ![Binder Logo & Spine Generator studio](../build/docs/images/logo-generator.png) |

---

## Browsing, Saved Views, Pokédex, Cart & Trades

| Saved Views (`/views`) | Shopping Cart (`/cart`) |
| --- | --- |
| ![Saved Views with favourites and multi-filter shop breakdown](../build/docs/images/saved-views.png) | ![Shopping Cart with market and buy-percentage totals](../build/docs/images/cart.png) |

| Card Search (`/search`) | Pokédex (`/pokedex`) |
| --- | --- |
| ![Public Card Search](../build/docs/images/card-search.png) | ![Pokédex Generation 1 tracker](../build/docs/images/pokedex.png) |

| Card Details & Variant Picker | Trades (`/trades`) |
| --- | --- |
| ![Card details and variant selector modal](../build/docs/images/card-details.png) | ![Trade builder and value comparison](../build/docs/images/trades.png) |

---

## Card Scanner & Settings

| Quick Card Scanner | Settings & 9 Themes |
| --- | --- |
| ![Quick Card Scanner camera guide](../build/docs/images/quick-scanner.png) | ![Settings with appearance, sync, schedules, and pricing tabs](../build/docs/images/settings.png) |

---

## Mobile / Phone Views (390px Full-Height)

Every page adapts cleanly to phone screens (`390px`) with zero horizontal overflow, full-height responsive stacking, single-page 2D Binder Planner tabs, mobile Trade Calculator side tabs, and compact action menus.

| Home (Admin) | Home (Guest) | Collections | Binders |
| --- | --- | --- | --- |
| ![Phone Admin Home](../build/docs/images/mobile/homepage.png) | ![Phone Guest Home](../build/docs/images/mobile/homepage-guest.png) | ![Phone Collections](../build/docs/images/mobile/collections.png) | ![Phone Binders](../build/docs/images/mobile/binders.png) |

| Binder Detail | Decks | Graded Collection | Custom Entries |
| --- | --- | --- | --- |
| ![Phone Binder Detail](../build/docs/images/mobile/binder-detail.png) | ![Phone Decks](../build/docs/images/mobile/decks.png) | ![Phone Graded Collection](../build/docs/images/mobile/graded.png) | ![Phone Custom Entries](../build/docs/images/mobile/custom-entries.png) |

| Shops Overview | Single Shop Inventory | Proxy Generator | Card Scanner |
| --- | --- | --- | --- |
| ![Phone Shops Overview](../build/docs/images/mobile/shops.png) | ![Phone Shop Inventory](../build/docs/images/mobile/shop-detail.png) | ![Phone Proxy Generator](../build/docs/images/mobile/proxies.png) | ![Phone Card Scanner](../build/docs/images/mobile/card-scanner.png) |

| Public Binder Planner | Trade Value Calculator | Binder Logo Generator | Saved Views |
| --- | --- | --- | --- |
| ![Phone Public Binder Planner](../build/docs/images/mobile/public-binder-planner.png) | ![Phone Trade Value Calculator](../build/docs/images/mobile/trade-calculator.png) | ![Phone Binder Logo Generator](../build/docs/images/mobile/logo-generator.png) | ![Phone Saved Views](../build/docs/images/mobile/saved-views.png) |

| Shopping Cart | Card Search | Pokédex | Admin Trades |
| --- | --- | --- | --- |
| ![Phone Shopping Cart](../build/docs/images/mobile/cart.png) | ![Phone Card Search](../build/docs/images/mobile/card-search.png) | ![Phone Pokédex](../build/docs/images/mobile/pokedex.png) | ![Phone Admin Trades](../build/docs/images/mobile/trades.png) |

| Settings |
| --- |
| ![Phone Settings](../build/docs/images/mobile/settings.png) |

---

<p align="center">
  Ready to run it yourself? Continue to <strong><a href="INSTALL.md">🛠️ Install, Build &amp; Database →</a></strong>
</p>

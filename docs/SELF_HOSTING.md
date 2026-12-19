<p align="center">
  <a href="../README.md">📖 Overview</a>
  &nbsp;|&nbsp;
  <a href="FEATURES.md">✨ Features &amp; Screenshots</a>
  &nbsp;|&nbsp;
  <a href="INSTALL.md">🛠️ Install, Build &amp; Database</a>
  &nbsp;|&nbsp;
  <strong>🌐 Self-Hosting &amp; Sharing</strong>
  &nbsp;|&nbsp;
  <a href="FAQ.md">❓ FAQ &amp; Troubleshooting</a>
  &nbsp;|&nbsp;
  <a href="https://jany888.github.io/pokevault/">🚀 Live Demo ↗</a>
</p>

# Self-Hosting, HTTPS & Public Sharing

PokeVault is designed to be safe when exposed publicly so friends, trading partners, or local league players can browse your published collection and use tools like the Proxy Generator without ever accessing admin controls.

---

## What Guests Can vs. Cannot See

| Area | Guest Access |
| --- | --- |
| **Official Sets / Collections** | Visible (read-only) |
| **Binders & Graded Collections** | Hidden by default; visible only when you toggle the **eye** button (`Public`) |
| **Decks, Trades, Wishlist, Settings, Admin AI Scanner, Fetch Logs** | **Admin-only** (never visible or writable by guests) |
| **Saved Views** | Only views you explicitly publish or share via link/QR |
| **Shopping Cart** | Device-local guest cart + shared cart snapshots/editable links |
| **Tools → Shops** | Visible when enabled in **Settings → General → Public Tools** and only for shops marked **Public** (hidden/private shops stay invisible) |
| **Tools → Proxy Generator (`/proxies`)** | Available to guests when enabled in **Settings → General → Public Tools** (strictly read-only public catalogue; drafts stay in browser `localStorage`) |
| **Tools → Card Scanner (`/scanner` & top bar icon)** | Available to guests when enabled in **Settings → General → Public Tools** or **Settings → Scanner** (uses strictly the free local Image Hash engine — never paid AI keys — rate-limited at 20 scans/min) |
| **Tools → Binder / Page Planner (`/binder-planner`)** | Available to guests when enabled in **Settings → General → Public Tools** (100% browser-local `IndexedDB` + temporary local artwork + `.pokevault-binder.json` export/import; zero server writes or uploads) |
| **Tools → Trade Value Calculator (`/trade-calculator`)** | Available to guests when enabled in **Settings → General → Public Tools** (100% browser-local `localStorage` + `.pokevault-trade.json` & stateless URL/QR sharing; zero server writes) |
| **Tools → Binder Logo Generator (`/logo-generator`)** | Available to guests when enabled in **Settings → General → Public Tools** (100% browser-local Canvas 2D/SVG/PDF rendering, local font loading, `.pokevault-logo.json`, and local `IndexedDB` cover handoff; zero server writes or uploads) |
| **Pokédex** | Controlled by your Pokédex visibility toggle (`Public` / `Private`) |

---

## Putting PokeVault Behind HTTPS (Reverse Proxy)

PokeVault serves both the React frontend and `/api/*` backend on a single port (`FRONTEND_PORT`, default `3000`). Put an HTTPS reverse proxy in front of it when exposing it on the internet.

### Caddy Example (Automatic HTTPS)

```caddyfile
cards.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

### Nginx Example

```nginx
server {
    listen 443 ssl http2;
    server_name cards.example.com;

    # Include your SSL certificate directives here

    client_max_body_size 25m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### Cloudflare Tunnel (Zero Open Ports)

If you prefer not to open router ports at home:

1. Run `cloudflared` on the same machine or Docker network.
2. Point your tunnel's public hostname (e.g. `cards.example.com`) to `http://localhost:3000` (or `http://pokevault:80` on the shared Docker network).

---

## Sharing Links & QR Codes

- **Binders & Collections:** Click the **Share** button inside any published binder or official collection to copy a direct link or download a scannable QR code (preserving your current filter state).
- **Saved Views:** Share a read-only view link or publish it so guests see it under **Saved views**.
- **Shopping Cart:** Generate a snapshot or editable shared cart link + QR code when meeting someone in person for trades or shop pickups.
- **Proxy Decklists:** Export any proxy list from **Tools → Proxy Generator** as text or `.txt` (with optional `[Reverse Holo]` variant tags) and send it to friends to paste or upload straight back into `/proxies`.

For advanced reverse-proxy auth headers and public-mode details, see [build/docs/REVERSE_PROXY_AUTH.md](../build/docs/REVERSE_PROXY_AUTH.md).

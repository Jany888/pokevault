---
name: flaresolverr
description: Choose the correct transport for PokeVault external fetches and configure or diagnose its private FlareSolverr challenge fallback, especially PriceCharting. Not a blanket proxy for APIs, assets or authenticated requests.
---

# Fetching with the existing FlareSolverr fallback

Consult this skill when adding/changing external fetches. Reuse an existing
provider client, cache and cooldown path before inventing another downloader.

## Choose the transport deliberately

| Fetch | Preferred path |
| --- | --- |
| Documented API, ordinary JSON response or image/static asset | Existing direct HTTP client with timeouts, cache and provider rate limits |
| Supported PriceCharting catalogue page or its JSON pagination | Existing provider fetch functions; direct Chrome-profile HTTP first, one browser attempt on a detected challenge |
| Another public provider's challenged HTML page | Inspect its contract; add a provider-specific bounded fallback only when the task needs it, with destination validation and mocked tests |
| Login-required/private endpoint, HTTP 401, ordinary permission-denied 403, or 429 | Use the proper authentication/error/backoff path; a solver is not a workaround for these responses |

Do not route every fetch through a browser: FlareSolverr is a challenge-solving
helper, not an ordinary forward proxy or a replacement for API clients. A 403
alone is not evidence of a browser challenge. Preserve `Retry-After`, provider
cooldowns, cached results and cancellation behavior.

## Repository wiring and reuse

- Service/configuration: [root Compose](../../../docker-compose.yml), service
  `flaresolverr`, pinned image `ghcr.io/flaresolverr/flaresolverr:v3.5.2`.
  It publishes no host port. Keep it private; do not expose its API to the public.
- The app container reaches `http://flaresolverr:8191/v1` through the Compose
  network. That hostname is not a host-machine address and localhost inside the
  app is not the helper.
- `PRICECHARTING_FLARESOLVERR_URL` selects the trusted helper endpoint. With the
  existing `${VAR-default}` Compose expression, **unset** uses the service
  default; an **explicit empty value disables** fallback. Do not silently replace
  this with `${VAR:-default}` or edit the user's environment file.
- [pricecharting_http.py](../../../build/backend/services/pricecharting_http.py)
  provides `create_client()` and challenge detection; callers use
  [pricecharting_artwork.py](../../../build/backend/services/pricecharting_artwork.py)
  and [pricecharting_prices.py](../../../build/backend/services/pricecharting_prices.py).
  Reuse their fetch/cache/cooldown path, not an ad-hoc direct solver call that
  bypasses provider controls.
- The transport allows HTTPS GET to `www.pricecharting.com` on the standard port,
  with `/game/pokemon-` or `/console/pokemon-` paths; it is not a generic client
  for arbitrary destinations. Do not weaken this allowlist to add a provider.
- Cardmarket shop offer syncing uses its own dedicated adapter in
  [cardmarket_http.py](../../../build/backend/services/cardmarket_http.py),
  strictly allowlisting HTTPS GET to `www.cardmarket.com` under
  `/<lang>/Pokemon/Users/<seller>/Offers` (reusing `CARDMARKET_FLARESOLVERR_URL`
  or `PRICECHARTING_FLARESOLVERR_URL` on detected Cloudflare challenges).

## Request/response contract

The existing adapter sends a JSON POST to the helper's `/v1` endpoint:

```json
{
  "cmd": "request.get",
  "url": "https://www.pricecharting.com/game/pokemon-obsidian-flames/ninetales-199",
  "maxTimeout": 45000,
  "disableMedia": true
}
```

This is a contract example, not a request to execute during every task. The
adapter uses a 50-second HTTP timeout with a 3-second connect timeout. It validates
both helper success (`status: "ok"`) and the solution's status, HTTPS host and
normalized requested path, and rejects an unsolved challenge (on HTTP 200, only
genuine Cloudflare interstitial pages count as unsolved — passive
`/cdn-cgi/challenge-platform/` scripts on normal 200 pages are allowed). HTTP 200
from the helper alone is not fetch success. JSON pagination may arrive wrapped in
HTML `<pre>`; the existing adapter handles that case. Helper failures record a
short diagnostic reason (`browser_helper_last_reason`, e.g. `unsolved_challenge`,
`redirect_mismatch`, `non_200_status`, `ConnectError`) without logging HTML or
cookies.

Cookies and the matching User-Agent stay together in memory for 900 seconds;
only matching public-site cookie domains are reused. Temporary browser sessions
are used, with no persistent helper volume. Do not log helper HTML, clearance
cookies, raw helper errors, or user credentials. If a later feature genuinely
needs persistent sessions, clean up sessions it owns and document that change.
Never send PokeVault auth tokens or private URLs to the browser helper.

The [official FlareSolverr API documentation](https://github.com/FlareSolverr/FlareSolverr#usage)
describes the request envelope, solution and session lifecycle. Check the pinned
version's support before adding parameters; do not upgrade the image incidentally.

## Local operations and verification

From the repository root, when starting a local stack is part of the task:

```sh
docker compose up -d flaresolverr
docker compose ps flaresolverr
docker compose logs --tail 100 flaresolverr
```

This starts only the helper, not the app or database. Do not start containers just
to validate a documentation edit. Settings > Pricing exposes the most recent
browser attempt through `connection_details()`; do not infer success from a
running container alone. See [deployment docs](../../../build/docs/DEPLOYMENT.md).

Use [test_pricecharting_http.py](../../../build/backend/tests/test_pricecharting_http.py)
for mocked checks of ordinary requests, solved/unsolved challenges, timeouts,
disabled helpers, 429 handling, cookie/UA reuse and disallowed destinations:
`python -m unittest discover -s tests -p test_pricecharting_http.py -v` from
[build/backend/](../../../build/backend/). Do not rely on live third-party sites
for regression tests. Report unavailable tooling/service errors, not an unbounded
retry loop. Apply [documentation maintenance](../documentation/SKILL.md) when
changing any endpoint, default, timeout or provider behavior described here.

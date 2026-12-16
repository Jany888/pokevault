# Scanner provider setup

PokeVault can scan cards with Google Gemini, hosted OpenAI, or a vision server that implements the OpenAI Chat Completions format. Changing the provider changes only the API connection. The scanner uses the same prompts, matching steps, queue, warnings, and retry countdown for every provider. Automatic visual verification remains enabled whenever the selected model proves that it can compare multiple images.

## Who configures what

The scanner is off by default. Select **AI scanner** or **Image hash scanner** in
**Settings → Scanner** to enable it. Turning it off hides scan buttons
in the cart and Card Search, rejects new scans and connection tests, and pauses
queued scans before their next dispatch. A request already in progress can
finish. Stored keys, provider settings, queued photos, and review results are
preserved; re-enabling promptly resumes queue recovery. Its automatic recovery
check runs every five minutes while enabled and is paused while disabled. New
uploads and explicit retries still start immediately. Expiry/upload/quota cleanup
runs hourly, including while the scanner is off. This switch uses the existing settings
table and requires no database migration.

- Scanning, scan results, private photos and scanner configuration require the signed-in administrator. Guests cannot submit scans or call their API endpoints.
- The administrator enables providers, sets their base URL, chooses allowed models and configures credentials in **Settings → AI Scanner**.
- The backend URL remains deployment configuration. Administrators can test a custom model under **Advanced model**. If it handles one image but cannot compare multiple images, the administrator can explicitly acknowledge and save it in limited mode.

## Quick scan and batch scan

- **Quick scan** opens a live camera for one card at a time (HTTPS or localhost)
  with a darkened blackout mask around a large `63:88` card cutout so the card fills
  the frame at maximum sensor resolution and only the bright cutout is cropped and sent.
  Switch between **Auto-capture: On** (captures when steady) and **Manual capture**
  (captures only when you press **Capture** or `Space`/`Enter`) so automatic detection
  never interrupts framing. Only one recognition request runs at a time. The best match
  opens in a result window; other candidate printings can be expanded. Close that window
  or choose **Continue scanning** to resume the same camera. No match is added to a
  binder/cart automatically. Done releases the camera; leaving quick scan cancels its
  pending browser request (an upstream request may already have been dispatched).
- **Batch scan** stages multiple photos, **one card per photo**, and submits
  them to Scan Queue as a list. Photos can come from camera capture or files.
  Before submission, remove/rephotograph unwanted staged images. After processing,
  **Retake photo** replaces one unresolved, completed/failed item's image and
  searches again without duplicating the item or changing the other results.
  Results and retry state for that item are reset; the retake is processed
  individually. Processing or already-resolved items cannot be replaced.
  Mobile browsers may offer their camera; desktop browsers offer a file picker.
  This is not a multi-card-per-photo detector.

## Local image hash scanner

The **Image hash scanner** identifies cards locally without an AI API key or OCR by combining
multi-pass OpenCV card contour detection / perspective flattening (bilateral edge-preserving
smoothing, CLAHE + saturation Canny edge passes, convex-hull / `minAreaRect` corner recovery
with cyclic corner ordering, and centered `63:88` fallback crops) with a **512-bit (`8 × uint64`)
multi-region perceptual and color signature** across four orientations (normal, mirrored, 180°,
and mirrored + 180°):

- **512-bit multi-region signature:** Combines illustration-window structure (`192` bits: `pHash`,
  horizontal `dHash`, vertical `dHash`), median-centered `8×8` CIE Lab `a*/b*` spatial color
  layout (`128` bits, white-balance tolerant), full-card structure (`128` bits: `pHash`, `dHash`),
  and center-subject structure (`64` bits: `pHash`), normalized with CLAHE contrast equalization.
- **Scope & upcoming collections:** Indexes locally downloaded card images, uploaded card
  overrides, and downloaded variant artwork for non-custom cards in **Settings → Data & Sync**
  languages (`tcgdex_sync_languages`), displaying `indexed / total catalogue cards` coverage.
  Any synced or upcoming set works automatically once its artwork is downloaded. After importing
  a catalogue database, click **Build / update hash index** once to populate the local index.
  Disabled languages are excluded immediately from counts and matches. No internet requests are
  made during indexing.
- **Automatic updates on image changes:** Uploading or removing a card image override,
  saving or removing variant artwork, undoing an artwork change, or caching a refreshed
  catalogue image automatically queues an incremental hash refresh for that card.
- **Configurable match percentage:** Minimum match score defaults to **75%** (recommended)
  and is configurable between **50%** and **95%**. Every candidate card at or above the
  configured percentage (up to the top 10) is returned so you can review reprints,
  languages, and variants before adding a card.
- **Image Hash Lab:** Administrators can open **Open Image Hash Lab** inside **Settings → Scanner**
  to upload or capture a test photo, pick an optional expected card, inspect the 3-stage visual
  pipeline (detected 4-corner quad overlay, flattened view with cyan illustration / amber center
  windows, and isolated illustration crop), diagnose unindexed or missing-artwork cards, compare
  per-component `%` scores across top candidates, save `data/image-hash-index/last-lab-run.json`,
  and export a compact JSON diagnostic report.
- **Derived storage:** Hashes are stored in `data/image-hash-index/catalogue.sqlite3` (schema v2;
  legacy v1 rows are cleared automatically on upgrade), separate from personal ownership data.

## Scan a card, see its price, and add it to the cart

1. In **Settings → Scanner**, select **AI scanner** and configure/test the provider, or
   select **Image hash scanner** and build the local hash index.
2. Open **Scan cards** in Card Search or the shopping cart. Photograph a card or
   upload saved images in **Batch scan**, then select **Start scanning**. Phone camera capture
   requires HTTPS or localhost; file upload is also available.
3. Scan Queue shows matching printings with name, collector number, language,
   set, release date, rarity and current cached market price. The AI reads the
   photo; catalogue data supplies the details and price. No AI-generated price
   is used. Current currency, EUR companions and English fallback rules apply.
4. Compare uncertain candidates with the photo. **Add to cart** opens the usual
   editor for the confirmed variant, RAW/graded choice, quantity and buy price.
   Adding to the cart does not mark anything owned or resolve/delete the scan.

A printing missing from the downloaded catalogue, or from a disabled language,
must be synced/enabled before it can be added to a cart. Missing prices remain
unknown. Saved scan candidates receive fresh catalogue prices when viewed,
without rescanning or rewriting the original recognition result.

A **base URL** is the address PokeVault sends scanner requests to. PokeVault adds `/chat/completions` to it, so an OpenAI-compatible base URL normally ends in `/v1`, for example `https://api.openai.com/v1` or `http://ollama:11434/v1`.

## Provider setup in the admin account

1. Open **Settings → AI Scanner**.
2. Choose a provider if the administrator enabled more than one.
3. Choose a model if the administrator approved more than one.
4. If an API key is requested, use the **Get a key** link and paste the key. Keys are stored but are never displayed again.
5. If a local model needs more than 30 seconds to answer, expand **Advanced request settings** and choose an **AI response timeout** of 60, 120, or 180 seconds. This is a maximum per AI response, not an added delay: fast responses still finish immediately. The choice is stored separately for each provider. Longer values also delay failure reporting when a provider is unavailable.
6. Select **Test and save**. PokeVault sends two tiny real images in one request to confirm multi-image input. Runtime visual verification may compare the source photo with several candidate references, so this is a small capability probe rather than an exact copy of a card scan. The complete configuration is saved atomically only after the test succeeds. Hosted providers may charge a very small amount for this request.

For administrators, the visible **Gemini model** selector also offers fixed
`gemini-3.8-flash` and `gemini-3.6-flash` choices. Selecting one keeps the entered
key and changes only the draft; **Test and save** is still required. These use
the existing administrator custom-model validation when they are outside the
deployment allowlist. No provider request is made merely by choosing a model.
Google documents [3.6 Flash](https://aistudio.google.com/docs/models/gemini-3.6-flash)
and [3.8 Flash](https://aistudio.google.com/docs/models/gemini-3.8-flash) as
image-input models. `gemini-flash-latest` is a moving alias, so a fixed model is
an explicit alternative to test when that alias is unavailable; it does not
guarantee capacity or API-project access.

If the two-image comparison fails but a follow-up one-image test succeeds, an administrator is shown an unchecked acknowledgment. Accepting it saves that administrator's provider/model selection in limited mode with visual verification disabled. It does not enable limited mode for other user accounts. This is never selected silently. A warning remains visible in Scanner Settings and in the card scanner so users know to review similar card matches carefully.

Provider and model changes cannot bypass this test. If the provider is temporarily unavailable, the existing saved configuration remains unchanged and the user can try again later. Removing a configured API key remains possible without a provider request.

The status at the top explains what is still needed:

- **Ready**: the selected provider has the required user settings.
- **API key required**: add or replace the key for the selected provider.
- **Retest required**: the compatible endpoint changed since this model was tested. Test and save again before scanning.
- **Administrator setup required**: the server has no usable approved model for that provider.

## Administrator setup

Put the chosen variables in the project `.env` file, then rebuild/recreate the app:

```bash
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build app
```

The build overlay compiles the source in `build/` and the root Compose file
applies the updated environment. There is one application service. Once its
image exists, runtime-only changes can use `docker compose up -d` without source.

Open Scanner Settings as an administrator afterward. The **Server setup details** section shows enabled providers, the sanitized destination, approved models, and whether each user needs a key. It never displays API keys.

If a compatible vision model is not in the approved list, expand **Advanced model**, enable **Use a custom model**, and enter its exact identifier. **Test and save** first verifies two-image input. If only the one-image fallback succeeds, the administrator may explicitly save limited mode. Custom models are available only to the administrator who tested them; normal users continue to receive the guarded administrator-approved dropdown.

Capability proof is bound to the selected provider, model, and configured endpoint. Changing `OPENAI_BASE_URL` invalidates the proof and blocks scanning until the configuration is tested again. PokeVault stores a non-reversible endpoint fingerprint for this comparison rather than copying endpoint credentials into the setting. Rotating `JWT_SECRET_KEY` (or its persisted secret file) also changes that fingerprint and therefore requires a retest.

### Google Gemini

Gemini remains the default and needs no provider opt-in. Users can create a key in [Google AI Studio](https://aistudio.google.com/apikey).

```env
GEMINI_MODEL=gemini-flash-latest
# Optional additional choices, comma-separated:
GEMINI_ALLOWED_MODELS=gemini-flash-latest
```

`GEMINI_API_KEY` can bootstrap the administrator's key on a new installation, but other users still add their own key in Settings:

```env
GEMINI_API_KEY=replace_with_admin_key
```

Google's official key documentation is available in the [Gemini API key guide](https://ai.google.dev/gemini-api/docs/api-key).

### Hosted OpenAI

Users create their own key on the [OpenAI API keys page](https://platform.openai.com/api-keys). Enable the provider explicitly:

```env
OPENAI_SCANNER_ENABLED=true
OPENAI_PROVIDER_LABEL=OpenAI
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-5.6-luna
OPENAI_ALLOWED_MODELS=gpt-5.6-luna
OPENAI_API_KEY_REQUIRED=true
```

Only add models that accept image input through Chat Completions. Model availability and billing depend on the user's OpenAI account.

### Ollama on the Docker host

Install Ollama on the host and pull a vision-capable model. The [official Ollama OpenAI compatibility guide](https://docs.ollama.com/api/openai-compatibility) includes image requests and currently demonstrates `qwen3-vl:8b`:

```bash
ollama pull qwen3-vl:8b
```

Configure PokeVault:

```env
OPENAI_SCANNER_ENABLED=true
OPENAI_PROVIDER_LABEL=Local Ollama
OPENAI_BASE_URL=http://host.docker.internal:11434/v1
OPENAI_MODEL=qwen3-vl:8b
OPENAI_ALLOWED_MODELS=qwen3-vl:8b
OPENAI_API_KEY_REQUIRED=false
```

On Linux, Ollama normally listens only on `127.0.0.1`, which a Docker container cannot reach through `host.docker.internal`. Configure Ollama with `OLLAMA_HOST=0.0.0.0:11434`, restart it, and use the host firewall to restrict port `11434` to trusted networks. See the [Ollama FAQ](https://docs.ollama.com/faq#how-do-i-configure-ollama-server) for the operating-system-specific service configuration.

### Ollama as another Compose service

Add an Ollama service to the same Compose project (or use a Compose override):

```yaml
services:
  ollama:
    image: ollama/ollama:latest
    restart: unless-stopped
    volumes:
      - ollama_data:/root/.ollama

volumes:
  ollama_data:
```

Then use the Compose service name as the host:

```env
OPENAI_SCANNER_ENABLED=true
OPENAI_PROVIDER_LABEL=Local Ollama
OPENAI_BASE_URL=http://ollama:11434/v1
OPENAI_MODEL=qwen3-vl:8b
OPENAI_ALLOWED_MODELS=qwen3-vl:8b
OPENAI_API_KEY_REQUIRED=false
```

Pull the model once the service is running:

```bash
docker compose exec ollama ollama pull qwen3-vl:8b
```

The Ollama port does not need to be published to the host when only PokeVault uses it on the Compose network.

### Other OpenAI-compatible providers

The same integration can work with llama.cpp, LM Studio, vLLM, or another hosted/local server when all of these are true:

- The server accepts `POST <base URL>/chat/completions`.
- The selected model supports image input.
- Images are accepted as `data:` URLs in `image_url` content blocks.
- The response uses the OpenAI Chat Completions `choices[].message.content` shape.
- The exact model identifier is present in `OPENAI_MODEL` or `OPENAI_ALLOWED_MODELS`, or an administrator tests it through **Advanced model**.
- Authentication accepts an optional `Authorization: Bearer <key>` header. Set `OPENAI_API_KEY_REQUIRED` accordingly.
- Rate limits should preferably use `Retry-After` (seconds or an HTTP date) or OpenAI-style `x-ratelimit-reset-requests` / `x-ratelimit-reset-tokens` headers.

Example:

```env
OPENAI_SCANNER_ENABLED=true
OPENAI_PROVIDER_LABEL=My Vision Server
OPENAI_BASE_URL=https://vision.example.com/v1
OPENAI_MODEL=vision-model-name
OPENAI_ALLOWED_MODELS=vision-model-name,vision-model-name-fast
OPENAI_API_KEY_REQUIRED=true
```

Do not add `/chat/completions` to `OPENAI_BASE_URL`; PokeVault adds that path itself. Do not point the base URL at an untrusted server: it receives card photos, prompts, and any key users submit for that provider.

## Queue and error behavior

Provider-specific errors are translated into the same scanner states:

- A temporary rate limit uses the provider's reset time when available and shows the normal queue countdown.
- If no reliable reset time is supplied, the queue uses bounded increasing delays.
- Invalid keys, unavailable models, unsupported image requests, malformed requests, and exhausted billing quota stop immediately with an actionable message instead of retrying for days.
- A provider block is shared safely across scans using a non-reversible credential fingerprint, or the configured endpoint for a keyless server. PokeVault does not repeatedly hit a provider that has already asked it to wait.

## Troubleshooting

| Message or symptom | What to check |
| --- | --- |
| API key required | Create a key using the link in Settings, paste it, test, and save. |
| API key rejected | Confirm the key belongs to the selected provider and is active. Replace it in Settings; the old value cannot be viewed. |
| Selected model is unavailable | Ask the administrator to correct the model name or allowlist and confirm that the model is installed/enabled upstream. |
| Administrator setup required | Check the environment variables and restart/recreate the backend. |
| Connection refused or timed out | Verify the base URL from inside the backend container. For a host Ollama service, check `host.docker.internal`, `OLLAMA_HOST`, and the firewall. |
| Limited scanner mode | The model passed one-image recognition but could not compare multiple images. Visual verification is disabled; review similar matches carefully, or switch to a multi-image-capable model. |
| Retest required after an endpoint change | `OPENAI_BASE_URL` no longer matches the endpoint used for the saved capability proof. Test and save the model again. |
| Rate limit countdown | Wait for the displayed time. PokeVault resumes the queued scan automatically. |
| Gemini HTTP 503 / overloaded | Google temporarily could not serve the selected model. The message names the model and status code. Respect the displayed retry time, or select another approved model. |
| Gemini HTTP 500 / 502 / 504 | These are reported as server/gateway or timeout failures, rather than all being labelled overloaded. Check the selected model and connection; queued scans retain retry metadata. |
| Daily quota or billing error | Check the provider account's quota and billing. Permanent billing exhaustion is not retried automatically. |

Use **Test** or **Test and save** in Scanner Settings for the real image-capability check. Avoid putting API keys in shell commands, URLs, screenshots, or issue reports.

Failed tests keep the entered key in the form and show a persistent explanation.
An upstream `Retry-After` is honored without immediate repeat requests; a
bounded retry/cooldown applies otherwise. Service cooldowns are shared by key
across scans. A cooldown message identifies an earlier service error rather
than implying that a newly selected model has already been contacted.
Sanitized fetch diagnostics include Gemini status codes, and
container/debug logs name the requested model without logging keys or upstream
response bodies. See [Google's retry guidance](https://aistudio.google.com/docs/troubleshooting).

## Privacy, costs, and backups

- Hosted providers receive the submitted card photos and prompts and may charge for both the initial recognition and automatic visual verification requests. Review that provider's privacy and retention terms.
- A local provider keeps model processing on the network at the configured base URL, but PokeVault cannot guarantee the behavior of that external service.
- User API keys are stored in the PokeVault database so queued scans can run later. They are never returned by the settings API or included in debug logs.
- Database backups can contain stored API keys. Protect backups like credentials, restrict access, and delete obsolete copies securely.
- At-rest application-level key encryption requires its own key-management and migration design. It is not enabled merely by selecting a different provider.

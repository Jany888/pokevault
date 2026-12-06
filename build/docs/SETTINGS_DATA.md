# Settings: sharing, recovery, artwork, and diagnostics

## Sharing the card catalogue

In **Settings → Data & Sync → Share card catalogue**, use **Export catalogue**.
The help button explains the contents. Give the downloaded
`pokevault-catalogue.sqlite3` file to another administrator, who uses
**Import catalogue** in the same section of their installation.

The seed contains official sets, card metadata in downloaded languages, official
variants, RAW source prices and recorded RAW history. Cached source and verified
variant images are included by default; turn off **Include cached catalogue and
verified variant artwork** to reduce the file size. Uploaded corrections to
official artwork are a separate opt-in. Private collection photos and list covers
are always excluded.

The seed does **not** include accounts/passwords, API keys, contacts, settings,
ownership, tracked Collections, Binders, Decks, Graded Collection records,
certificates/notes, Pokédex preferences/progress, carts, custom cards/variants,
or artwork decision history. Export reads the original database without changing
it. Your personal data stays in your installation.

Import adds missing catalogue records in one transaction. Existing card metadata,
prices, images, variants, personal lists, ownership and Pokédex preferences win.
Variant IDs are remapped so imported corrections stay attached to the right
printing. Recorded RAW price history is merged, keeping existing observations
for the same dates. Import is repeatable and does not duplicate entries.
**Enable imported card languages** optionally adds those languages to the
receiver's download settings. This is the only configuration changed by import.

Use a catalogue from the same app version. Files must be at most 2 GiB. If the
image library makes an export larger, export without cached artwork; ordinary
images can download when viewed without scraping the card catalogue again.
Import validates the dedicated format and table allowlist and rejects a full
personal database backup. A failed import rolls back its changes. No restart or
database schema migration is required.

## Full backup and CSV

**Download Backup** is a separate full SQLite snapshot. It includes personal
records, uploaded images, list covers, image history, and committed WAL data.
Keep it private. It is not the catalogue-sharing file. Regenerable Pokédex
artwork stored on disk is downloaded again as needed; use the deployment's
complete directory backup procedure to preserve all on-disk caches/logs too.

**Import Backup** validates and stages a compatible full database. It applies
on the next container restart, with a safety snapshot of the previous database.
It does not overwrite the live database as soon as the file is selected. Invalid
uploads leave the current database and any already-validated staged restore
unchanged. The existing 2 GiB limit also applies to full backup uploads.

**Export CSV** exports current independent Collection, Binder, Deck and Graded
Collection entries, including required/owned/missing quantities, grading company
and grade, currency, unit/EUR prices, owned value and price fallback indicators.
It includes missing tracked variants; it is not a full catalogue or restorable
backup. Spreadsheet formula prefixes in names are escaped. Older inventory CSV
clients retain their original API; Settings uses the current checklist export.

Large downloads/imports show a pending state and do not use the normal short
browser API timeout. The catalogue proxy permits uploads up to the API limit.
Failures produce a visible message and release the busy controls.

## Image review and undo

**Dismiss** in **Settings → Card images** confirms the current image and prevents
automatic replacement. Uploading a corrected image from the review screen,
Collection, Binder, Deck, or another image editor marks its existing review entry
as uploaded/correct. A default-image upload resolves the card's existing variant
reviews; a variant upload resolves that variant. Removing an upload returns the
entry to the downloaded image or review state as appropriate.

Open **Image history** to search uploads, removals, manual review decisions, and
replaced downloaded images. History begins with this update; old overwritten
images cannot be recovered retroactively. Saved images can be enlarged before
choosing **Undo this change**. Undo restores the image and review state from
before that change, and records the current state so the undo can itself be
reversed. History and saved bytes stay in the existing SQLite tables and full
backups; they are private and excluded from catalogue sharing.

**Clear image cache** now clears the actual database source-image cache,
regenerable Pokédex artwork, and nginx's public artwork cache. It preserves
uploaded corrections, verified downloaded variant corrections, private card
photos, list covers, and history. Reload after clearing to refresh thumbnails.
The separate delete-private-photos action retains its existing warnings.

## Debug mode and AI Scanner

**Debug Mode** records API route/status/timing for every feature, background sync
queue stages/counters, missing/fallback prices, image cache hits/misses, artwork
decisions, catalogue transfers, exports/backups, and browser navigation/errors,
proxy/QR work and local cart availability actions. It takes effect immediately.
Download the log from Data & Sync. Logging rotates at 2 MiB with three previous
files; it is a troubleshooting log, not a permanent audit trail.

Routes are logged using parameter templates, so share tokens are not logged.
Bodies, headers, contact values and private photos are not intentionally logged;
known credential patterns are redacted, and database parameter logging is hidden.
Detailed scanner image diagnostics remain a separate opt-in and are not enabled
by general Debug Mode.

The scanner provider, model/key, connection test, fallback and scanner-diagnostics
controls are now in **AI Scanner**, separate from General. The tab explains the
existing photo → identification → catalogue match → review workflow. Potential
extensions include guided scanning for missing cards, batch review improvements,
and graded-label recognition with manual confirmation. Those extensions are ideas,
not additional automated ownership or grading changes.

## Home contacts

In **General → Homepage contact information**, configure Discord, email and
Instagram. Each starts hidden. Use each eye button and **Save contacts** to
publish independently. Only enabled, nonempty values appear under **Get in
touch** on Home. Instagram opens the profile; email opens a mail client; Discord
can be a profile/invite link, a numeric user ID (redirecting to
`https://discord.com/users/<id>`), or a copyable username. A username alone
cannot reliably open a profile. Values are runtime database settings, empty and
hidden by default; never seed real personal contact values in source, environment
examples, screenshots or demo fixtures. Hidden values are omitted
from the public API, rather than hidden only with styling. Open Home pages
refresh the contact section every 30 seconds.

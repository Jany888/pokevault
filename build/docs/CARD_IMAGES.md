# Local card images

The combined manual **Sync** queues a resumable image-download phase. It saves small
and large scans for every card in the selected collection, or all enabled card
languages when no collection is selected. Set logos/symbols are saved too.
Original source URLs remain in the existing card and set records.

**Settings → Schedules → Card images on disk** controls the catalogue-wide
image check (24 hours by default), with a separate Run now button. Automatic
catalogue/metadata updates can queue only new/changed image links; empty metadata
passes do not start a full image check. See [background schedules](FETCH_SCHEDULES.md).

In **Settings → Data & Sync**, choose **Download images to disk** to run this
phase independently. **Fill missing data** skips existing files; **Refetch &
replace downloaded data** downloads the originals again. Uploaded corrections
and verified variant images retain priority. Progress shows downloads, existing
files, copies from the database, and unavailable images. Jobs can be cancelled,
resume after restart, and pause after upstream access/rate/connection failures.
Other sync jobs can continue during an image-source pause.

## Files and existing databases

Docker stores these images under `./data/card-images` beside the root Compose
file, mounted at `/app/data/card-images`. The image files are content-addressed;
atomic manifests map existing card/size/variant keys to their bytes. Identical
image bytes share one file. The image API serves local files through the same
URLs used by the app. An image not downloaded yet can still be fetched on first
view. Failed downloads keep existing valid files.

Within `data/card-images`, `blobs/<prefix>/<hash>.img` contains the image bytes
and `entries/<hash>.json` maps each card/size/variant key to a blob and its MIME
type. The `.img` extension does not change the underlying JPEG/PNG/WebP format.
Pokédex sprites and artwork are separate, in `data/pokedex-images/sprites` and
`data/pokedex-images/artwork`.

On Linux, these directories use `0755` and image/cache-manifest files use `0644`.
Startup repairs older `0700` directories and `0600` image files. Newly written
atomic image files also get `0644`, including uploaded corrections. Database
copies of corrections and their history are retained. See the
[storage permissions instructions](DEPLOYMENT.md#persistent-storage).

No table, column, schema-version, or card/variant ID migration is required.
Existing SQLite image-cache rows are copied to disk when needed or by the image
job. They are not deleted by this change. New regenerable catalogue downloads
are written to disk, avoiding growth of SQLite with every original card scan.
Existing custom uploads and automatic variant corrections are also mirrored to
disk, while retaining their database copies for full SQLite backups and history.

Rebuild with the updated root Compose file so the new persistent mount is used:

```sh
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

Then press **Sync**, or run the independent image job. The first complete
download can take time; source failures are reported and pending work is kept.
After building, `build/` can still be removed; keep the installed Docker image,
the root Compose file, `.env`, and the persistent database/data directories.

## Uploading and restoring

**Replace image → Save image** makes the uploaded image the active local image
for that card or exact variant in all lists. Catalogue sync does not overwrite
that choice. Changes continue to appear in the existing image history.

**Restore original from URL** downloads the saved small/large source URLs
before removing the correction. If downloading fails, the correction remains.
A correction uploaded while restoration is running is also kept. A versioned
image URL makes the browser display a successful restore immediately. An exact
variant restore uses the original catalogue artwork even when the card has a
separate default upload, and keeps that variant out of automatic image review.
The existing remove-correction button remains available for returning to the
next saved default or automatic variant image without refetching the source.

## Backups, export and cache clearing

For a complete offline move, stop the app and copy **both** `db/` and `data/`,
including `data/card-images`. A full SQLite backup keeps original URLs, uploaded
corrections, automatic variant corrections, ownership and image history. The
regenerable disk catalogue files require copying the data directory or running
Sync after restoring onto a new host.

Catalogue export with cached artwork includes eligible disk images. Import
writes original catalogue scans to disk and keeps existing personal data and
corrections. The existing 2 GiB catalogue-export limit still applies; an export
without cached artwork stays available for larger catalogues.

**Clear image cache** removes regenerable disk scans, source aliases and old
regenerable database cache rows. It preserves uploaded/verified variant images
and their history. Run the image job to download the originals again.


## Copying an older image cache

The supplied Compose configuration already uses `data/card-images`. Files are
hashed `.img` blobs; their original JPEG/PNG/WebP MIME type is in the JSON entries.
Local databases in `db/` now use the sibling `data/card-images` directory too.
If an older installation used `db/card-images`, copy its valid images and legacy
SQLite image-cache bytes without changing database keys:

```sh
docker compose exec app python scripts/migrate_card_images.py --to-root /app/data/card-images --from-root /app/db/card-images
```

The command preserves source files and valid destination corrections. Database
URLs, IDs and image keys stay unchanged, so no SQL path rewrite is needed. Keep
`data/card-images` with the app when moving hosts. Automatic image inventory uses
an incremental checkpoint after completion; missing source images remain eligible
for retry without forcing a full rescan. Clear image cache resets the checkpoint.

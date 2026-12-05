# Original-set and Prize Pack repair

Some TCGCollector reprint tiles reuse a card ID and display a Prize Pack symbol
while the title identifies the original expansion. Imports now prefer that exact
title expansion. Normal/Holo/Reverse Holo variants belong to the original set;
Play! Prize Pack collections enroll only their Play! variants. WC variants keep
their existing deck scoping.

The packaged verified startup repair includes Torterra `tcgc37065_en` in Brilliant
Stars (`tcgc11453`), with a SQLite backup before changing the primary assignment.
The next catalogue sync also detects legacy cards incorrectly assigned to a
downloaded Prize Pack, refreshes those lists even when their manifests are
complete, and repairs checklist enrollment. Unowned invalid entries are removed;
owned entries move/merge into an unambiguous correct collection without changing
the total number owned. An uncertain owned destination is reported and preserved.

After rebuilding with the updated source, preview a source-verified repair:

```sh
docker compose exec app python scripts/repair_collector_set_membership.py --set tcgc11453 --set tcgc1218
```

Then apply it, including an automatic SQLite backup:

```sh
docker compose exec app python scripts/repair_collector_set_membership.py --set tcgc11453 --set tcgc1218 --apply
```

For all downloaded Prize Pack and WC source lists instead, replace the two
`--set` arguments with `--all-reprints`. `--language en` is the default. Each
source list is fetched once without prices or per-card detail requests. A refused
or unverifiable source response aborts before the primary repair is applied.

The script uses the app's configured database, including the legacy filename
fallback. `--database /path/to/file.sqlite3` and `--backup-dir /path/to/backups`
can be supplied for an offline local installation. Dry runs use read-only SQLite
connections. Apply verifies that primary assignments have not changed since
the preview was fetched and rolls back conflicting changes.

The repair uses the existing schema. Card/variant IDs, image overrides, URLs,
personal binders/decks and price history are retained. Misplaced collection
ownership is moved rather than discarded; merges exceeding 99 copies abort.
Review any `unresolved_owned_entries` in the printed report before manually
reassigning those entries.

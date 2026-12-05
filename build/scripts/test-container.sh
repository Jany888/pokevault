#!/bin/bash
set -Eeuo pipefail

image="${1:?Usage: bash scripts/test-container.sh IMAGE}"
container="pokevault-smoke-$$"
volume="${container}-data"
runtime_volume="${container}-runtime"
password="smoke-${RANDOM}-${RANDOM}-${RANDOM}"

cleanup() {
  local status=$?
  trap - EXIT
  if ((status != 0)); then
    docker logs "$container" >&2 2>/dev/null || true
  fi
  docker rm -f "$container" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
  docker volume rm "$runtime_volume" >/dev/null 2>&1 || true
  exit "$status"
}

trap cleanup EXIT
trap 'exit 1' TERM INT

start_container() {
  docker run -d --name "$container" \
    -p 127.0.0.1::80 \
    -e ADMIN_PASSWORD="$password" \
    --mount "type=volume,source=${volume},target=/app/db" \
    --mount "type=volume,source=${runtime_volume},target=/app/data,volume-nocopy" \
    "$image" >/dev/null
}

wait_for_health() {
  local state
  local health
  for ((attempt = 0; attempt < 180; attempt++)); do
    state="$(docker inspect --format '{{.State.Status}}' "$container")"
    health="$(docker inspect --format '{{.State.Health.Status}}' "$container")"
    if [[ "$state" != running ]]; then
      echo >&2 "Container exited before becoming healthy."
      return 1
    fi
    if [[ "$health" == healthy ]]; then
      return 0
    fi
    sleep 2
  done
  echo >&2 "Container did not become healthy."
  return 1
}

stop_container() {
  docker stop --time 60 "$container" >/dev/null
  if [[ "$(docker inspect --format '{{.State.ExitCode}}' "$container")" != 0 ]]; then
    echo >&2 "Container did not shut down cleanly."
    return 1
  fi
  docker rm "$container" >/dev/null
}

expect_http_status() {
  local expected="$1"
  shift
  local actual
  actual="$(curl --silent --show-error --max-time 30 --output /dev/null --write-out '%{http_code}' "$@")"
  if [[ "$actual" != "$expected" ]]; then
    echo >&2 "Expected HTTP ${expected}, received ${actual}."
    return 1
  fi
}

docker volume create "$volume" >/dev/null
docker volume create "$runtime_volume" >/dev/null
start_container
wait_for_health

docker exec "$container" python -m unittest discover -s tests -p test_sqlite_database.py -v
docker exec "$container" python -m unittest discover -s tests -p test_backup.py -v
docker exec "$container" python -m unittest discover -s tests -p test_full_sync_guard.py -v

base_url="http://$(docker port "$container" 80/tcp)"
curl --fail --silent --show-error "${base_url}/" | grep -q '<div id="root">'
curl --fail --silent --show-error "${base_url}/collection" | grep -q '<div id="root">'
curl --fail --silent --show-error "${base_url}/api/health" | grep -q '"status":"ok"'
expect_http_status 200 "${base_url}/api/checklists/collections"
curl --fail --silent --show-error "${base_url}/api/checklists/collections/languages" \
  | docker exec -i "$container" python -c 'import json, sys; assert json.load(sys.stdin)["languages"] == ["en"]'
expect_http_status 401 "${base_url}/api/collection/"
expect_http_status 401 -X PUT -H 'Content-Type: application/json' --data '{}' "${base_url}/api/settings/"
expect_http_status 404 "${base_url}/api/social/leaderboard"

login_json="$(curl --fail --silent --show-error --max-time 30 \
  --data-urlencode username=admin --data-urlencode "password=${password}" "${base_url}/api/auth/login")"
token="$(printf '%s' "$login_json" | docker exec -i "$container" python -c 'import json, sys; data = json.load(sys.stdin); assert data["user"]["role"] == "admin"; print(data["access_token"])')"

# Match Compose's empty parent data mount, without Docker copying image data
# into a fresh named volume and concealing missing bundled-resource bugs.
docker exec "$container" python -c 'from pathlib import Path; from services.pokedex import load_pokedex; assert not Path("/app/data/pokedex.json").exists(); assert len(load_pokedex()) == 1025'
curl --fail --silent --show-error -H "Authorization: Bearer ${token}" "${base_url}/api/pokedex?lang=en" \
  | docker exec -i "$container" python -c 'import json, sys; data = json.load(sys.stdin); assert data["summary"]["total"] == 1025 and data["entries"][0]["name_en"] == "Bulbasaur"'
expect_http_status 200 -X PUT -H "Authorization: Bearer ${token}" -H 'Content-Type: application/json' \
  --data '{"is_public":true}' "${base_url}/api/pokedex/visibility"
expect_http_status 200 "${base_url}/api/pokedex?lang=en"
expect_http_status 200 -H "Authorization: Bearer ${token}" "${base_url}/api/collection/"
expect_http_status 404 -H "Authorization: Bearer ${token}" "${base_url}/api/community/supporters"
expect_http_status 404 -H "Authorization: Bearer ${token}" "${base_url}/api/github/contributors"
expect_http_status 404 -H "Authorization: Bearer ${token}" "${base_url}/api/github/rescue-donations"
expect_http_status 404 -X POST -H "Authorization: Bearer ${token}" \
  -H 'Content-Type: application/json' --data '{}' "${base_url}/api/auth/users"
curl --fail --silent --show-error --max-time 30 -X PUT \
  -H "Authorization: Bearer ${token}" -H 'Content-Type: application/json' \
  --data '{"language":"de"}' "${base_url}/api/settings/" \
  | docker exec -i "$container" python -c 'import json, sys; data = json.load(sys.stdin); assert data["language"] == "en" and data["tcgdex_sync_languages"] == "en"'

docker exec -i "$container" python - <<'PY'
from database import SessionLocal
from models import Card, Set
with SessionLocal() as db:
    db.add(Set(id="smoke_en", tcg_set_id="smoke", name="Smoke Set", lang="en", total=1))
    db.add(Card(id="smoke-card_en", tcg_card_id="smoke-card", set_id="smoke", name="Smoke Card", lang="en",
                variants_normal=True, variants_reverse=True, variants_holo=False, price_trend=4, price_trend_holo=9))
    db.commit()
PY

list_json="$(curl --fail --silent --show-error -X POST -H "Authorization: Bearer ${token}" \
  -H 'Content-Type: application/json' --data '{"name":"Smoke Binder","type":"binder"}' "${base_url}/api/checklists/lists")"
list_id="$(printf '%s' "$list_json" | docker exec -i "$container" python -c 'import json, sys; print(json.load(sys.stdin)["id"])')"
curl --fail --silent --show-error -X POST -H "Authorization: Bearer ${token}" \
  -H 'Content-Type: application/json' --data '{"card_ids":["smoke-card_en"]}' "${base_url}/api/checklists/lists/${list_id}/cards" \
  | docker exec -i "$container" python -c 'import json, sys; assert json.load(sys.stdin)["added"] == 2'
detail_json="$(curl --fail --silent --show-error -H "Authorization: Bearer ${token}" "${base_url}/api/checklists/lists/${list_id}")"
entry_id="$(printf '%s' "$detail_json" | docker exec -i "$container" python -c 'import json, sys; entries = json.load(sys.stdin)["entries"]; assert all(entry["required_quantity"] == 1 and entry["owned_quantity"] == 0 for entry in entries); print(next(entry["id"] for entry in entries if entry["variant"] == "Normal"))')"
curl --fail --silent --show-error -X PUT -H "Authorization: Bearer ${token}" \
  -H 'Content-Type: application/json' --data '{"owned_quantity":1}' "${base_url}/api/checklists/lists/${list_id}/entries/${entry_id}" >/dev/null
curl --fail --silent --show-error -X POST -H "Authorization: Bearer ${token}" \
  -H 'Content-Type: application/json' --data '{"card_ids":["smoke-card_en"]}' "${base_url}/api/checklists/lists/${list_id}/cards" \
  | docker exec -i "$container" python -c 'import json, sys; data = json.load(sys.stdin); assert data["added"] == 0 and data["skipped"] == 2'
curl --fail --silent --show-error -H "Authorization: Bearer ${token}" "${base_url}/api/checklists/lists/${list_id}" \
  | docker exec -i "$container" python -c 'import json, sys; entry = next(entry for entry in json.load(sys.stdin)["entries"] if entry["variant"] == "Normal"); assert entry["owned_quantity"] == 1 and entry["required_quantity"] == 1'
curl --fail --silent --show-error -X POST -H "Authorization: Bearer ${token}" \
  -H 'Content-Type: application/json' --data '{"card_id":"smoke-card_en","name":"Ink Error","price_override":7}' "${base_url}/api/checklists/custom-variants" >/dev/null
curl --fail --silent --show-error -H "Authorization: Bearer ${token}" "${base_url}/api/checklists/catalogue?list_id=${list_id}&q=Smoke" \
  | docker exec -i "$container" python -c 'import json, sys; card = json.load(sys.stdin)["cards"][0]; assert card["inclusion"] == "partial"; assert any(variant["is_custom"] and variant["name"] == "Ink Error" for variant in card["variants"])'
official_json="$(curl --fail --silent --show-error -X POST -H "Authorization: Bearer ${token}" "${base_url}/api/checklists/collections/smoke_en")"
official_id="$(printf '%s' "$official_json" | docker exec -i "$container" python -c 'import json, sys; print(json.load(sys.stdin)["list"]["id"])')"
official_entry_id="$(printf '%s' "$official_json" | docker exec -i "$container" python -c 'import json, sys; entries = json.load(sys.stdin)["entries"]; assert len(entries) == 2; print(next(entry["id"] for entry in entries if entry["variant"] == "Normal"))')"
curl --fail --silent --show-error -X PUT -H "Authorization: Bearer ${token}" \
  -H 'Content-Type: application/json' --data '{"owned_quantity":1}' "${base_url}/api/checklists/lists/${official_id}/entries/${official_entry_id}" >/dev/null
curl --fail --silent --show-error -H "Authorization: Bearer ${token}" "${base_url}/api/checklists/summary" \
  | docker exec -i "$container" python -c 'import json, sys; data = json.load(sys.stdin); assert data["collections_value"] == 4 and data["binders_value"] == 4 and data["total_value"] == 8'
expect_http_status 200 "${base_url}/api/checklists/collections/smoke_en"
expect_http_status 401 -X PUT -H 'Content-Type: application/json' --data '{"owned_quantity":1}' "${base_url}/api/checklists/lists/${list_id}/entries/${entry_id}"

docker exec -i "$container" python - <<'PY'
from database import SessionLocal
from models import Card
from services.fetch_diagnostics import record_fetch_failure
with SessionLocal() as db:
    db.add(Card(id="smoke-special_en", tcg_card_id="smoke-special", name="Smoke Special", lang="en", price_trend=1,
                variants_detailed=[
                    {"type": "normal", "variantId": "normal", "pricing": {"cardmarket": {"trend": 4}}},
                    {"type": "holo", "foil": "cosmos", "stamp": ["set-logo"], "variantId": "special", "pricing": {"cardmarket": {"trend": 25}}},
                ]))
    db.commit()
record_fetch_failure("https://user:password@api.tcgdex.net/v2/en/cards/smoke-log?api_key=secret", status=403, headers={"cf-ray": "smoke-request"})
PY
curl --fail --silent --show-error -X POST -H "Authorization: Bearer ${token}" \
  -H 'Content-Type: application/json' --data '{"card_ids":["smoke-special_en"]}' "${base_url}/api/checklists/lists/${list_id}/cards" \
  | docker exec -i "$container" python -c 'import json, sys; assert json.load(sys.stdin)["added"] == 2'
curl --fail --silent --show-error -H "Authorization: Bearer ${token}" "${base_url}/api/checklists/lists/${list_id}" \
  | docker exec -i "$container" python -c 'import json, sys; entry = next(entry for entry in json.load(sys.stdin)["entries"] if entry["card"]["id"] == "smoke-special_en" and "Cosmos" in entry["variant"]); assert not entry["is_custom_variant"] and entry["price"] == 25 and entry["source_variant_id"] == "special"'
expect_http_status 401 "${base_url}/api/settings/fetch-log"
expect_http_status 401 "${base_url}/api/settings/fetch-log/download"
curl --fail --silent --show-error -H "Authorization: Bearer ${token}" "${base_url}/api/settings/fetch-log?status=403" \
  | docker exec -i "$container" python -c 'import json, sys; data = json.load(sys.stdin); entry = next(entry for entry in data["events"] if "smoke-log" in entry["url"]); assert entry["status"] == 403 and entry["request_id"] == "smoke-request"; assert "password" not in json.dumps(data) and "secret" not in json.dumps(data)'
expect_http_status 200 -H "Authorization: Bearer ${token}" "${base_url}/api/settings/fetch-log/download"

expect_http_status 401 "${base_url}/api/backup/download"
expect_http_status 200 -H "Authorization: Bearer ${token}" "${base_url}/api/backup/download"
docker exec -i "$container" python - <<'PY'
from sqlalchemy import inspect, text
from database import engine
with engine.begin() as connection:
    assert connection.exec_driver_sql("PRAGMA journal_mode").scalar_one() == "wal"
    assert connection.exec_driver_sql("PRAGMA foreign_keys").scalar_one() == 1
    assert connection.exec_driver_sql("PRAGMA integrity_check").scalar_one() == "ok"
    assert connection.exec_driver_sql("PRAGMA foreign_key_check").first() is None
    assert {"cards", "sets", "card_variants", "checklist_entries", "binders", "users", "settings"}.issubset(inspect(connection).get_table_names())
    connection.execute(text("INSERT INTO settings (key, value) VALUES ('container_smoke_test', 'persisted')"))
PY

docker exec -i "$container" python - <<'PY'
import asyncio
from pathlib import Path
from types import SimpleNamespace
from starlette.datastructures import UploadFile
from sqlalchemy import text
from api.backup import restore_backup
from database import engine
from services.sqlite_database import create_snapshot, pending_restore_path
snapshot = create_snapshot(engine, Path("/app/backups/smoke.sqlite3"))
with engine.begin() as connection:
    connection.execute(text("UPDATE settings SET value='after-snapshot' WHERE key='container_smoke_test'"))
with snapshot.open("rb") as source:
    result = asyncio.run(restore_backup(UploadFile(file=source, filename="smoke.sqlite3"), current_user=SimpleNamespace(role="admin")))
assert result["restart_required"] and pending_restore_path(engine).is_file()
with engine.connect() as connection:
    assert connection.execute(text("SELECT value FROM settings WHERE key='container_smoke_test'")).scalar_one() == "after-snapshot"
PY

stop_container
start_container
wait_for_health

docker exec -i "$container" python - <<'PY'
from sqlalchemy import text
from database import engine
from pathlib import Path
from services.sqlite_database import pending_restore_path
with engine.connect() as connection:
    assert connection.execute(text("SELECT value FROM settings WHERE key='container_smoke_test'")).scalar_one() == "persisted", "Database contents did not survive container replacement"
    assert connection.exec_driver_sql("PRAGMA foreign_key_check").first() is None
assert not pending_restore_path(engine).exists()
assert list(Path("/app/backups").glob("pre_restore_*.sqlite3"))
PY
docker exec "$container" python -c 'from services.fetch_diagnostics import read_fetch_failures; assert any("smoke-log" in entry["url"] for entry in read_fetch_failures(status=403)["events"])'

stop_container
echo "PASS: focused SQLite tests, frontend, admin/guest access, independent checklists, detailed official variants/prices, protected persistent fetch logs, SQLite snapshots/integrity/persistence/staged restore, and clean shutdown."

#!/bin/bash
set -Eeuo pipefail
# Data-directory and public-image modes are set explicitly by the backend.
# Keep private files (including newly created databases) private by default.
umask 077

case "${1:-serve}" in
  healthcheck)
    exec python -c 'import json, urllib.request; response = urllib.request.urlopen("http://127.0.0.1/api/health", timeout=5); assert json.load(response).get("status") == "ok"'
    ;;
  serve) ;;
  *) exec "$@" ;;
esac

api_pid=""
nginx_pid=""

shutdown() {
  local status=$?
  trap - EXIT TERM INT
  if [[ -n "$nginx_pid" ]]; then
    kill -QUIT "$nginx_pid" 2>/dev/null || true
  fi
  if [[ -n "$api_pid" ]]; then
    kill -TERM "$api_pid" 2>/dev/null || true
  fi
  if [[ -n "$nginx_pid" ]]; then
    wait "$nginx_pid" 2>/dev/null || true
  fi
  if [[ -n "$api_pid" ]]; then
    wait "$api_pid" 2>/dev/null || true
  fi
  exit "$status"
}

trap shutdown EXIT
trap 'exit 0' TERM INT

configure-public-mode
nginx -t

uvicorn main:app --host 127.0.0.1 --port 8000 --timeout-graceful-shutdown 30 &
api_pid=$!
nginx -g 'daemon off;' &
nginx_pid=$!

if wait -n "$api_pid" "$nginx_pid"; then
  status=1
else
  status=$?
fi
echo >&2 "A required service exited; stopping the container."
exit "$status"

# Local Docker stack

Run commands from the repository root. Prerequisite: Docker with the Compose
plugin. The tracked [base Compose file](../../docker-compose.yml) defines `app`
(nginx + FastAPI + SQLite) and `flaresolverr`. The tracked
[source-build overlay](../../build/docker-compose.build.yml) uses
[build/Dockerfile](../../build/Dockerfile) with [build/](../../build/) as its context.

## Configuration

Use the root [.env.example](../../.env.example) to prepare a private `.env` only
if none exists. Fill required credentials locally, choose an unused port, and
choose `DB_FOLDER` deliberately. For experiments, point it to a new disposable
directory rather than an existing database. Do not overwrite local settings.
Do not print resolved Compose configuration into shared logs: it may expose
expanded secrets.

Base Compose files and the source-build overlay stay tracked. Local
`docker-compose.override.yml`, `compose.override.yml`, and `*.local.yml` stay
ignored. Never commit real environment files, keys, or credentials.

## Commands (reference, not permission to change a running deployment)

Build and run current source on an explicitly selected local dataset:

```sh
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
docker compose ps
docker compose logs --tail 100 app
```

`docker compose up -d` alone uses the base file's image rather than necessarily
building current source. The root Compose bind mounts are runtime storage:
`DB_FOLDER` to `/app/db`, `./data` to `/app/data`, `./backups` to `/app/backups`.
Logs can contain private information; redact before sharing.

For external fetches and PriceCharting browser-helper configuration, read the
[FlareSolverr skill](flaresolverr/SKILL.md). The helper is private to the Compose
network and is a challenge fallback, not a replacement for every HTTP request.

For container/backend testing details see [the project README](../../build/README.md)
and [testing.md](testing.md). Starting/rebuilding an app can trigger startup
backups/repairs; do not do so against live storage just for a hygiene task.

Never run `docker compose down -v`, remove databases, delete bind mounts, prune
user volumes, or change live storage as an incidental cleanup step.

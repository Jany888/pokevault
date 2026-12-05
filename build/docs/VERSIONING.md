# Version automation

The application keeps one version in `build/VERSION`, `build/frontend/package.json`, both
root version entries in `build/frontend/package-lock.json`, and the build README
badge/current-version text. The runtime Compose file runs `pokevault:local`
and does not carry a release-version image tag. Version checks still accept
matching published-image tags when inspecting historical commits.
Run commands from the deployment directory beside Compose.
Use `node build/scripts/bump-version.mjs patch` or an explicit `major.minor.patch`
version to update them together. `--dry-run` prints the affected files without
writing. Versions must satisfy SemVer and Docker image tag rules, so `+build`
suffixes are not supported. Prereleases such as `2.0.0-rc.1` are supported.

## Local Checks

With Node installed, validate the version files without contacting an upstream
repository:

```bash
node build/scripts/check-version.mjs
```

The version tests also require Git to create temporary, local fixture repositories:

```bash
node --test build/scripts/version.test.mjs build/scripts/check-compose-ports.test.mjs
```

Optional checks can compare a local commit and inspect locally available tags:

```bash
node build/scripts/check-version.mjs --base HEAD~1 --check-tags
```

No command above fetches, pushes, or publishes source. Choose the comparison
commit yourself; a local build does not require the upstream repository.

## No Hosted Automation

GitHub workflows, PR templates, Weblate bots, and workflow-only tests are not
included. Changing the version does not create a release or publish an image.
Repository-host settings, remotes, and existing server-side branch protections
are outside this local checkout and are not changed by removing automation files.

Rebuild the local app after source or version changes:

```bash
docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
```

The application version is independent of SQLite's schema version. A version bump
does not convert data or bypass schema validation. See [DEPLOYMENT.md](DEPLOYMENT.md)
for backup and restore behavior.

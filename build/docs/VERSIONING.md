# Version automation

The application keeps one version in `build/VERSION`, `build/frontend/package.json`, both
root version entries in `build/frontend/package-lock.json`, and the build README
badge and current-version text when present. A badge-only README is supported;
existing current-version text must match VERSION. The runtime Compose file runs `pokevault:local`
and does not carry a release-version image tag. Version checks still accept
matching published-image tags when inspecting historical commits.
Run commands from the deployment directory beside Compose.
Use `node build/scripts/bump-version.mjs patch` or an explicit `major.minor.patch`
version to update them together. `--dry-run` prints the affected files without
writing. Versions must satisfy SemVer and Docker image tag rules, so `+build`
suffixes are not supported. Prereleases such as `2.0.0-rc.1` are supported.

## AI-assisted version decisions and PR notes

Use the repository-local [versioning skill](../../.github/skills/versioning/SKILL.md)
for change classification, deciding whether automation already owns the bump,
and avoiding repeated bumps within one PR. Read the current `build/VERSION` at
task time; do not infer it from remembered historical release numbers.

The user-established baseline was reconciled to `1.0.0` on 2026-12-05, replacing
stale `1.57.9` metadata. This one-time correction does not change the scripts'
normal no-downgrade guard or create a release. Future version proposals are
calculated from the relevant release baseline, not reset to `1.0.0`.

Keep the fixed-name [PR description](../../.github/PR_DESCRIPTION.md) up to date
throughout an editing task. Replace/reinitialize an existing summary only on
`main` when starting a confirmed new change set. On any other branch, preserve
the accumulated notes for committed and uncommitted work, even with a clean
worktree or unchanged version. Inspect commits ahead of the PR target as well
as the current diff; correct/reconcile existing items and append new ones instead
of generating new summary filenames. If the file is missing, create it from the
verified cumulative scope on any branch. Documentation/AI guidance changes alone
do not require a release bump by default. See the skill for scope and base-version
handling when unrelated changes are already present.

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

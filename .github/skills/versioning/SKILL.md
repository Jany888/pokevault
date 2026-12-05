---
name: versioning
description: Propose and synchronize PokeVault release versions and maintain the fixed PR description during change-producing tasks. Read-only reviews inspect these artifacts without modifying them.
---

# Version decisions and PR descriptions

## Establish the change set before editing

Read the [AI guide](../../AGENTS.md) and [version automation contract](../../../build/docs/VERSIONING.md).
Inspect staged, unstaged and untracked paths, plus any existing
[PR_DESCRIPTION.md](../../PR_DESCRIPTION.md). For a large worktree, summarize
status and inspect scoped diffs rather than dumping runtime filenames/content.
Record which work predates this task; do not attribute an unrelated existing diff
to the task or touch its staging. Determine the intended PR/base revision from
available local context; ask if competing release bases would change the result.

The current version is read from [build/VERSION](../../../build/VERSION), not an
old README, a remembered number, or this skill. The user-established baseline is
now `1.0.0`; that is a historical starting point, not a value to reset on each task.

## Always use one PR description filename

Maintain **`.github/PR_DESCRIPTION.md`**. Do not generate dated/versioned summary
filenames or a second changelog for the same purpose. Apply these rules to
editing tasks, not read-only reviews or advice:

| State at task start | Required handling |
| --- | --- |
| Clean worktree | Initialize the summary for the new change set before edits; if a prior PR's summary exists, start fresh rather than carry shipped changes forward. Append/reconcile actual changes as work proceeds. |
| Dirty worktree and summary missing | Create it and describe the relevant existing changes that can be verified; explicitly exclude unrelated/unknown work. |
| Dirty worktree and summary present | Keep the current change-set summary. Correct existing entries when behavior changes, append genuinely new changes, and remove entries for reverted work. Preserve unrelated user-authored notes. |

For this decision, inspect both index and worktree changes. A previously changed
summary by itself does not make an otherwise clean worktree a continuing code
change set. Do not reset a summary midway through the same active task. Ask if
the user identifies a new PR despite an existing dirty worktree.

Use the existing summary's structure when useful. Otherwise include: summary,
scope/base revision when known, baseline/proposed version and rationale,
added/changed/fixed items, tests actually run with results, style impact,
migration/breaking-change notes, and known limitations. Leave pending work marked
pending; do not present plans as implemented behavior. Keep the document
paste-ready, with no secrets or local absolute paths. Update it before finishing
and whenever accepted decisions or implementation outcomes change.

## Select a version from the cumulative PR delta

| Change relative to release baseline | Proposal |
| --- | --- |
| Breaking API, behavior, configuration or data compatibility | Next major; explain the break and migration |
| Backward-compatible user-facing functionality | Next minor |
| Backward-compatible bug/security fix or shipped behavior correction | Next patch |
| Documentation, AI guidance, tests or behavior-preserving maintenance only | No release bump by default; state the unchanged proposed version and why |

Examples from baseline `1.0.0`: bugfix -> `1.0.1`; compatible feature -> `1.1.0`;
breaking change -> `2.0.0`. Several tasks in one PR use the highest required level
against the **same release baseline**, not a new patch per prompt. For example,
adding a bugfix to an already proposed `1.1.0` feature PR keeps `1.1.0` unless
the compatibility classification changes. Do not overwrite an explicitly chosen
user version or prerelease policy. If public compatibility expectations are
unclear, present examples and ask before choosing the breaking behavior.

Record the proposal and reasoning even when another mechanism owns applying it.
Check actual workflows/release configuration before claiming an automatic bump
will happen. A helper script alone is not automation. If a workflow/user already
set the correct target for this change set, preserve it and do not bump twice.
If the active release workflow owns the bump, name that mechanism and leave
application files unchanged. Otherwise update the synchronized files yourself
when a bump is required; do not leave a justified bump only in prose.

## Apply and verify synchronized versions

Normal release updates run from the repository root:

```sh
node build/scripts/bump-version.mjs patch --dry-run
node build/scripts/bump-version.mjs patch
node build/scripts/check-version.mjs
```

For minor/major/prerelease decisions pass the computed explicit SemVer instead
of `patch`, first with `--dry-run`, then without. The CLI accepts `patch` or an
explicit version, not `minor`/`major` keywords. Use a compatible Node runtime.

The existing [version module](../../../build/scripts/version.mjs) synchronizes:

- [build/VERSION](../../../build/VERSION).
- [frontend/package.json](../../../build/frontend/package.json) top-level version.
- [frontend/package-lock.json](../../../build/frontend/package-lock.json) top-level
  version and `packages[""].version`; never rewrite dependency versions.
- [README.md](../../../build/README.md) version badge and current-version text.
- Matching historical release-image tags when applicable. Current
  [Compose](../../../docker-compose.yml) uses `pokevault:local`, so do not replace
  it with a release tag or change the FlareSolverr image during an app bump.

Do not use `npm version` alone, which misses the other files. Do not disable the
CLI's no-downgrade guard. An explicit user-requested baseline reset is a separate,
documented one-time correction, not the normal bump path. If Node is unavailable,
make only deterministic, targeted version-field edits when needed, validate JSON
and all synchronized values, and report the Node checker as not run. Do not
install a new runtime or reformat the lockfile just for a version edit.

Where warranted, run the focused existing version tests:
`node --test build/scripts/version.test.mjs`. A version bump does not run
migrations, stage changes, create tags/releases, push or publish anything.

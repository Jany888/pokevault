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

**Only replace/reinitialize an existing PR description when the checked-out
branch is exactly `main`, and a genuinely new change set is being started.**
Being clean or keeping the same version is not a PR boundary. On every other
branch, preserve the accumulated description and reconcile/append changes,
including changes already committed on that branch. Treat detached HEAD or an
unknown branch conservatively: preserve the existing summary.

Before deciding, inspect the branch and local history as well as the worktree:

```sh
git branch --show-current
git status --short --branch
git log --oneline main..HEAD
```

The final command assumes local `main` exists. Use the known local target/base
reference when it does not; do not fetch or invent a base just to reset notes.
Inspect the cumulative target-to-HEAD diff plus staged/unstaged/untracked work.
Ahead-of-target commits are still part of the pending PR even if the working
directory is clean or the branch is up to date with its own remote.

| Branch / state at task start | Required handling |
| --- | --- |
| Any branch, summary missing | Create it from verified cumulative branch commits and current work; explicitly exclude unrelated/unknown changes. |
| `main`, clean, starting a confirmed new change set | May initialize a fresh summary instead of carrying a completed PR's notes forward. Preserve notes if commits/release context show work is still pending. |
| `main`, dirty or continuing pending work | Keep/reconcile the existing summary; append new changes without discarding valid prior entries. |
| Any non-`main` branch, clean or dirty | Never replace/reset the existing summary. Preserve committed and uncommitted PR entries; correct changed/reverted items and append new ones. |
| Detached HEAD, unknown branch/base or uncertain PR boundary | Preserve the summary; clarify only if needed rather than guessing that work has shipped. |

Read the summary from disk even if Git ignores it (as this repository currently
does): its absence from `git status` does not mean it is missing or disposable.
Do not reset it midway through a task. Preserve user-authored notes and valid
earlier changes; remove entries only when the corresponding work is actually
reverted, superseded or outside the verified PR scope, not merely committed.

Example: on `dev` with a clean worktree, unchanged version `1.0.0`, and an
`AI integration` commit ahead of `main`, keep the AI-integration description and
append the design-catalog work. Neither committing nor an unchanged version
means the earlier work was merged/released.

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
- [README.md](../../../build/README.md) version badge and current-version text
  when present. A badge-only README is supported; do not restore a deliberately
  removed version sentence. Existing version text must still match VERSION.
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

# Contributor prompt templates

Copy a template into a task and fill its placeholders. Read the canonical
[AI guide](../AGENTS.md) first; these templates do not authorize deployment,
database changes, staging, or index cleanup.

| Template | Use |
| --- | --- |
| [Initial / quiet execution](initial.md) | Start a task with minimal narration, full-quality work and optional questions last |
| [Feature implementation](feature-implementation.md) | Add behavior with explicit acceptance criteria and all-style coverage |
| [Bugfix](bugfix.md) | Reproduce an issue and make a focused regression fix |
| [Refactor](refactor.md) | Improve structure while preserving behavior |
| [Review](review.md) | Read-only correctness, styles, data-safety, and regression review |

Focused references: [styles](../skills/styles.md), [testing](../skills/testing.md),
[database](../skills/database.md), [Docker](../skills/docker.md).

Change-producing tasks also use [versioning](../skills/versioning/SKILL.md) and
[documentation maintenance](../skills/documentation/SKILL.md). Fetch-related
work uses [FlareSolverr guidance](../skills/flaresolverr/SKILL.md). Keep the
fixed-name [PR description](../PR_DESCRIPTION.md) ready to paste into a PR.

UI work first consults the [design-reference skill](../skills/design-reference/SKILL.md)
and [design catalog](../../build/docs/design-reference.html). Include design IDs
in feature requests so a reviewer and agent can discuss the same exact example.

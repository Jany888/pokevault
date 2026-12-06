# Feature implementation

## Request

- Feature: <describe the desired behavior>
- Acceptance criteria: <observable outcomes>
- Constraints / out of scope: <compatibility, performance, permissions>

Read [AGENTS.md](../AGENTS.md). Locate the existing frontend/backend code and
tests under [build/](../../build/); keep unrelated changes untouched.

## Reuse the existing designs

Read the [design-reference skill](../skills/design-reference/SKILL.md) before
implementing UI. Review the [HTML catalog](../../build/docs/design-reference.html)
or [machine-readable source index](../../build/docs/design-reference.index.json),
choose the existing design/component IDs to reuse, and note the relevant admin/
guest context and styles. Honor any IDs supplied by the user. Inspect the mapped
source implementation and import its shared component instead of copying generated
preview HTML. If no existing pattern fits, show the nearest options and clarify
the material visual/behavioral difference before inventing a new design.

## Clarify gray areas

Before implementation, identify missing decisions about observable behavior,
edge cases, permissions, persistence, or style-specific behavior. Read existing
docs/tests and prior user answers first. If uncertainty remains, ask the user a
focused question with a concrete example, plausible choices, and a recommended
behavior with reasons. Example: "If this card already exists, should Add increase
quantity or show a duplicate error?" Do not silently choose material product
behavior or treat no reply as agreement. Continue work that does not depend on
the answer, then record the decision in acceptance criteria and relevant tests.
Defer genuinely non-blocking preference questions to the end of the final result;
do not defer questions that determine the correctness of the implementation.

## Styles Rule

The application settings expose multiple selectable styles. When implementing
ANY new feature, you MUST:
1. Locate the settings module and enumerate the available styles.
2. Ensure the feature works correctly under EVERY style, or explicitly
   document which styles it supports and why.
3. Update the styles documentation if a new style-relevant option is added.
4. Add/update tests that cover each style where behavior differs.

Use [skills/styles.md](../skills/styles.md) to find the settings UI, theme IDs,
CSS tokens and tests. Include a style/support/verification matrix in the result.

## Workflow

1. Inspect status and identify the existing implementation and relevant tests.
   Use [versioning](../skills/versioning/SKILL.md) to initialize or reconcile
   [PR_DESCRIPTION.md](../PR_DESCRIPTION.md) without attributing unrelated work
   to this feature.
2. Resolve material gray areas with the user, then explain the approach,
   affected routes/components/services, settings, and
   data/schema impact. Plan any schema evolution separately; no live DB changes.
3. Implement the smallest cohesive change using existing components, semantic
   theme tokens, translation conventions, accessibility and responsive patterns.
4. Follow [documentation maintenance](../skills/documentation/SKILL.md): update
   product docs and affected AI instructions/prompts/skills together. Theme
   renames must also update the styles skill. For external fetches, consult
   [FlareSolverr](../skills/flaresolverr/SKILL.md) and reuse existing transports.
   For UI changes, regenerate/check the design reference and add a curated
   fixture when introducing a genuinely new design. Preserve existing IDs.
   This is required before completion: run `design:generate`, `design:check`
   and `test:design`; compare admin/guest without losing the review position.
   If blocked, explicitly report the preview as stale/unverified.
   Keep README images current too: `docs:screenshots` wraps preview generation
   and image capture; `docs:screenshots:check` validates both. Follow the
   [screenshot skill](../skills/readme-screenshots/SKILL.md).
5. Add meaningful acceptance/regression tests, including per-style differences.
   Run focused checks from [skills/testing.md](../skills/testing.md).
6. Propose a version based on the change set; update synchronized version files
   if no other mechanism owns that update. Reconcile the fixed PR description,
   including corrected/reverted changes, testing and known limitations.
7. Report files changed, acceptance results, style coverage, actual checks run,
   and anything blocked or unsupported (with reasons).

Never edit runtime data, credentials, or local overrides. Do not stage all files,
untrack files, reset state, delete data, deploy, or commit as a side effect.

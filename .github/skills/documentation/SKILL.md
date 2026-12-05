---
name: documentation
description: Keep PokeVault product documentation, AI instructions, prompts and skill docs accurate when implementation, settings, paths or tooling change. Update affected guidance as part of the same editing task.
---

# Keep documentation and AI guidance synchronized

Treat the [AI guide](../../AGENTS.md), [prompts](../../prompts/) and
[skill docs](../) as maintained documentation, not frozen bootstrap files.
When files change, check what those changes invalidate and update affected
guidance in the same task. Do not rewrite every document for an unrelated edit.
Read-only review requests report drift rather than fixing files.

For **any UI/design change**, maintaining the design preview is a required part
of completion, not optional documentation follow-up. This includes bugfixes,
refactors, visible copy, role/layout changes, interactive states, themes and CSS
tokens. Update the actual page/demo or curated fixture as needed, regenerate the
HTML/index/ID registry, run `design:check` and `test:design`, and visually review
the relevant admin/guest states and styles. The normal frontend `npm test` also
runs the stale-preview guard. If tools/checks are unavailable, report the preview
as blocked/unverified instead of claiming the UI task is fully verified.

Keep the concise root README linked to the detailed guide and interactive UI
reference. For UI/design changes, also follow [README screenshots](../readme-screenshots/SKILL.md):
`docs:screenshots` regenerates the reference and the three source-backed images;
`docs:screenshots:check` validates both. Do not leave README images stale or
replace user edits to the detailed guide as part of routine screenshot maintenance.

## Find impacted guidance from the actual diff

Read the relevant code, schemas/configuration and tests first. Search for old
names, paths, commands or assumptions in both [build/docs/](../../../build/docs/)
and [.github/](../../). Correct inaccurate statements, examples and links;
remove claims about behavior that no longer exists. Match the current source,
not an old audit snapshot. When no documentation is affected, record that the
check found no required update instead of inventing busywork.

| Changed source or contract | Check/update |
| --- | --- |
| Theme IDs, labels, count, CSS tokens, persistence or settings | [Styles skill](../styles.md), AI guide theme references, feature prompt assumptions, frontend/settings docs and per-style tests |
| UI markup, components, roles, routes or design tokens | [Design-reference skill](../design-reference/SKILL.md), HTML/source-index regeneration, stable ID registry and any affected curated examples |
| API, schema, user-visible behavior or permissions | Relevant product docs, examples, acceptance criteria and API/test guidance |
| Paths, modules or folder layout | AI guide folder map, prompt/skill source links, imports/commands shown in docs |
| Test/build/install commands or dependencies | [Testing skill](../testing.md), AI guide commands and relevant prompts |
| Compose services, endpoints or fetch/cooldown behavior | [Docker skill](../docker.md), [FlareSolverr skill](../flaresolverr/SKILL.md) and deployment docs |
| Release/version files or automation | [Versioning skill](../versioning/SKILL.md), versioning docs, README current-version fields and PR description |
| AI workflow decisions or contributor rules | Canonical AI guide, affected prompts and skills; keep root guide a pointer |

Example: if `water` is renamed to `ocean`, enumerate the new theme list from
source, update the styles skill's ID/name table, relevant docs/tests, and decide
how saved `water` preferences behave. Ask the user about ambiguous persistence
behavior rather than letting a documentation edit silently choose it.

## Verify and report

- Confirm documented commands/paths/settings still exist and are correct for the
  current layout. Use relative Markdown links inside documentation.
- Recheck touched Markdown links and search for obsolete names in affected docs.
- Preserve the required Styles Rule verbatim in the canonical AI guide and
  feature template; keep theme-specific snapshots accurate elsewhere.
- Do not document unimplemented behavior as complete, fabricate test results,
  copy credentials, or change historical records merely to hide old versions.
- Use [versioning](../versioning/SKILL.md) to reconcile the fixed
  [PR description](../../PR_DESCRIPTION.md). Include documentation updates and
  any unresolved drift or unavailable checks in the final report.

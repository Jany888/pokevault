# Behavior-preserving refactor

- Target code: <paths/symbols>
- Problem to improve: <duplication, coupling, readability, performance>
- Invariants / compatibility constraints: <list>
- Explicitly excluded work: <list>

Read [AGENTS.md](../AGENTS.md) and the relevant [skill docs](../skills/).

1. Inspect status and existing callers/tests. State the behaviors and public
   interfaces that must remain unchanged, including every selectable style.
2. Propose a bounded structural change within the current source layout.
3. Refactor in small steps; follow local conventions. Avoid unrelated formatting,
   dependency upgrades, schema changes, translation churn or folder moves.
4. Run existing relevant tests. Add coverage only where a meaningful invariant
   is currently unprotected; check style differences and responsive states.
5. Follow [documentation maintenance](../skills/documentation/SKILL.md) when
   paths, conventions or instructions change. Use [versioning](../skills/versioning/SKILL.md)
   for the fixed [PR description](../PR_DESCRIPTION.md) and version decision;
   a behavior-preserving refactor does not automatically require a release bump.
   If rendered UI/design changes, update the affected preview/demo and run
   `design:generate`, `design:check` and `test:design` before completion; preserve
   stable IDs and in-place admin/guest comparison. Report blocked checks.
   Keep README images matched to the changed UI using
   [README screenshot maintenance](../skills/readme-screenshots/SKILL.md).
6. Report structural changes, preserved invariants, verification results and any
   remaining risks. Treat intentional behavior changes as separate feature work.

Leave runtime data, environment files, local overrides and existing staging
untouched. No reset, untracking, deletion, commit or deployment is authorized.

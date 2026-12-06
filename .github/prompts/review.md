# Read-only change review

- Review scope: <specific paths, diff or commits>
- Intended behavior / acceptance criteria: <describe>
- Special concerns: <security, correctness, performance, styles, data safety>

Read [AGENTS.md](../AGENTS.md), [styles](../skills/styles.md),
[testing](../skills/testing.md), and [database](../skills/database.md).

1. Inspect status and the scoped diff; separate pre-existing work from the
   requested review. Do not edit files or alter the index.
2. Trace the behavior through callers, settings, API routes/services and tests.
3. Check all selectable styles, semantic CSS tokens, accessibility, responsive
   states, translations, compatibility and meaningful regression coverage.
4. Check for credentials, runtime data/databases, ignored-but-already-tracked
   files, unsafe schema changes and destructive deployment commands.
   Check [documentation](../skills/documentation/SKILL.md) and
   [versioning](../skills/versioning/SKILL.md) requirements: updated AI skills,
   version consistency and an accurate [PR description](../PR_DESCRIPTION.md).
   Report gaps without updating these files during a read-only review.
5. Report actionable findings ordered by severity. Include path/line, impact,
   reproduction or evidence, and a suggested correction. Distinguish confirmed
   problems from questions; state explicitly if no actionable findings exist.
6. Summarize actual checks run and coverage gaps. Run checks only when they use
   an isolated environment and do not write to the user's live data.

Do not repair, stage, untrack, delete, commit or deploy as part of this review.

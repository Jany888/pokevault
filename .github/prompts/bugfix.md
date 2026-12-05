# Bugfix

- Symptom and expected behavior: <describe>
- Reproduction steps / inputs: <describe without private data or secrets>
- Affected page, API, style(s), browser/device: <describe>
- Acceptance criteria: <describe>

Read [AGENTS.md](../AGENTS.md), [styles](../skills/styles.md), and
[testing](../skills/testing.md).

1. Inspect the existing diff without changing the index. Locate the failure in
   the current source under [build/](../../build/).
2. Reproduce in a disposable environment. Identify the root cause, not just the
   visible symptom; check whether it affects each selectable style.
3. Add a focused regression test that fails for the original bug when practical.
4. Make the smallest fix, preserving API contracts, translations, styles,
   accessibility and unrelated behavior.
5. Run relevant checks and follow [documentation maintenance](../skills/documentation/SKILL.md)
   for affected docs and AI instructions. Use [versioning](../skills/versioning/SKILL.md)
   to initialize/update the fixed [PR description](../PR_DESCRIPTION.md), propose
   the appropriate version, and avoid duplicate bumps.
   If the fix changes any UI/design, update its preview/demo in the same task and
   run `npm run design:generate`, `npm run design:check` and `npm run test:design`
   from the frontend directory. A stale preview is not a completed UI fix.
   Refresh README images through [the screenshot skill](../skills/readme-screenshots/SKILL.md)
   (`docs:screenshots` / `docs:screenshots:check`) when the UI changes.
6. Report cause, fix, regression evidence, style coverage, and unverified cases.
   Do not claim checks that were not run.

Do not use live databases, credentials or uploads as fixtures. No destructive
cleanup, blanket staging, index changes, or deployment is authorized.

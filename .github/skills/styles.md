# Selectable styles

## Required rule

The application settings expose multiple selectable styles. When implementing
ANY new feature, you MUST:
1. Locate the settings module and enumerate the available styles.
2. Ensure the feature works correctly under EVERY style, or explicitly
   document which styles it supports and why.
3. Update the styles documentation if a new style-relevant option is added.
4. Add/update tests that cover each style where behavior differs.

## Source of truth

- Settings selector: [Settings.jsx](../../build/frontend/src/pages/Settings.jsx),
  the General tab's theme section.
- Available themes and persistence: [useTheme.js](../../build/frontend/src/hooks/useTheme.js),
  `THEMES` and `useTheme`. Stored in browser `localStorage` under `theme`.
- CSS variables and per-theme overrides: [index.css](../../build/frontend/src/index.css).
- Initial theme before React renders: [main.jsx](../../build/frontend/src/main.jsx).
- Related appearance preferences: [SettingsContext.jsx](../../build/frontend/src/contexts/SettingsContext.jsx)
  and the settings page. Check these too when a feature adds a display option.
- Existing browser coverage examples: [checklists.spec.js](../../build/frontend/tests/visual/checklists.spec.js)
  and [navigation-and-search.spec.js](../../build/frontend/tests/visual/navigation-and-search.spec.js).

## Current styles (audit snapshot; re-read the hook for every feature)

| ID | Display name |
| --- | --- |
| `default` | Pokemon Red |
| `fire` | Fire |
| `water` | Water |
| `grass` | Grass |
| `electric` | Electric |
| `psychic` | Psychic |
| `dragon` | Dragon |
| `dark` | Dark |
| `fairy` | Fairy |

The default style removes `data-theme` from the HTML root; other styles set it
to the theme ID. There is no separate light theme in this list.

## Implementation and verification

Use existing semantic theme tokens (`--color-bg`, `--color-surface`, `--color-card`, `--color-elevated`, `--color-border`, `--color-brand-red`, `--color-brand-contrast`) rather than hardcoding one theme's colors. Never pair `bg-brand-red` with `text-white`; always use `text-brand-contrast` so bright themes (`electric`, `water`, `grass`, `fairy`, `psychic`) maintain WCAG AA (`>= 4.5:1`) contrast. Every checkbox must use the shared `Checkbox` component (`20×20px` rigid size). Check text/controls, focus/hover/selected/disabled/error states, contrast,
loading/empty states, and mobile/desktop layouts across all nine themes.
For visual work, exercise the real settings selector and persistence path;
setting `data-theme` alone is not a persistence test. Parameterize browser tests
when behavior differs by theme. For style-neutral/backend-only work, record why
all themes are unaffected and test the shared behavior.

Update this document and relevant frontend docs whenever theme IDs, settings,
tokens, or style-relevant options change. Report unsupported themes and reasons
explicitly; do not silently test only the default style.

Treat theme renames, additions/removals and persistence changes as documentation
changes too: refresh this table, source links, examples, affected prompts and any
theme counts in the AI guide using [documentation maintenance](documentation/SKILL.md).

Use the [design catalog](../../build/docs/design-reference.html) to review all
styles against existing patterns. It reads the theme list and CSS from source;
regenerate it when those change, following [design-reference guidance](design-reference/SKILL.md).
Catalog snapshots do not replace behavioral tests of the live settings selector.

Checklist ownership borders are semantic across every style: missing is red,
partly owned is orange, and owned is green. Review `DS-CARD-OWNERSHIP-STATES` in
the catalog. Available copies in another list are a separate hint, and the shared
card frame's data/price/artwork fallback colors are not ownership indicators.

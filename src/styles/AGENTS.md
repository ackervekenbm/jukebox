# Styling notes

For any UI styling, in this folder or in a component.

- `src/theme.ts` + `src/styles/` — CSS-variable themes
  (`midnight`/`paper`/`club`/`forest`); new UI styles must use existing `--*`
  tokens, never hardcoded colors. One file per area (`base`, `shell`,
  `collection`, `detail`, `cabinet`, …), pulled in by `src/styles.css` in
  cascade order; put a rule in its area's file, keeping that order in mind.
  Each screen has its own class prefix (`stats-` for the stats screen,
  `storage-` for Settings → Advanced, `cabinet-`, …); never reuse another
  screen's classes, or its rules leak in (#187, #193).

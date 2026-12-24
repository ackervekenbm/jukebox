# Documentation

For any change a user or contributor would notice, and for plans, the banner and screenshots.

## README upkeep (mandatory)

`README.md` is the project's public front page, so it has to match the app.
Before opening a PR, check the README against your change and update it in
the **same PR** when you add, remove or rename a feature, a control or a setting;
change a command, script, port, environment variable or image tag; change what
is stored where (browser, server, sync document); or change a screen shown in
the screenshots (regenerate them, see below). Keep its style: short highlights
up top, detail in the collapsible sections, plain user-facing wording, no
internal jargon. If nothing in the README is affected, strike it through in the PR
checklist. The agent docs (every `AGENTS.md` and `docs/agents/`) and
`docs/deploy/` (deployment) follow the same rule.

New facts go in the topic file or the nested `AGENTS.md` they belong to; the
root `AGENTS.md` keeps only what every task needs. Aim for about 50 lines there,
but don't cut or squeeze useful rules to hit the number.

## Demo, banner and screenshots

`npm run demo` runs the app against `scripts/demo-discogs.mjs`, a local stand-in
for the Discogs API with an invented collection and generated SVG covers (sign in
as `demo`, any token; data in `data/demo`). The README images in
`docs/screenshots/` come from it via `scripts/screenshots.mjs` (Playwright,
installed with `--no-save`, deliberately not a dependency). Never put a real
collection or real cover art in the repo. When a screen in the screenshots
changes visibly, regenerate them. The README banner is `scripts/banner.html`,
rendered by the same script to `docs/screenshots/banner.webp`.

## Working docs stay out of the repo

Plans, specs, design mockups and screenshots are working documents: write them
locally (`docs/superpowers/` and `.superpowers/` are git-ignored) or in the
issue/PR, never commit them. What outlives the work goes into the README, the
agent docs (`AGENTS.md` files, `docs/agents/`) or `docs/deploy/`. The README screenshots in `docs/screenshots/` are the
exception: they are part of the README (see above).

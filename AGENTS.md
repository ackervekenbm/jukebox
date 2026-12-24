# Jukebox

A React 19 + TypeScript + Vite progressive web app that renders a Discogs
collection from the user's personal access token. Collection data lives in the
browser (IndexedDB, localStorage, service-worker caches); a small Express
server inside the container serves the static app, the same-origin `/discogs`
proxy, and the `/api` sync store (SQLite) that backs cross-device features.

## Verify every change

```bash
npm run build && npm test   # typecheck, lint, client and server builds, then vitest
```

## Always

- Create a GitHub issue before starting work; one issue, one branch, one PR.
- Never push to `main`, and merge your own PR only when the maintainer asks.
- Update the README and these docs in the same PR as the change they describe.
- Never commit plans, specs, mockups or working screenshots.
- Never put a real collection or real cover art in the repo.

## Copyright headers

The licence is AGPL-3.0-or-later (`LICENSE`). Every tracked `.ts`, `.tsx`, `.js`, `.mjs`
and `.css` file starts with

```ts
// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later
```

(a `/* … */` block in CSS, after a shebang in scripts). `npm run lint` runs
`scripts/check-headers.mjs`, which fails on a tracked file without it; `node
scripts/check-headers.mjs --fix` adds it (files are checked once `git add`ed).

## Read before you work on

- Issues, branches, commits, PRs: [docs/agents/git-workflow.md](docs/agents/git-workflow.md)
- README, docs, plans, banner, screenshots: [docs/agents/documentation.md](docs/agents/documentation.md)
- Dependencies, tests, CI, Docker image, the production host: [docs/agents/build-and-release.md](docs/agents/build-and-release.md)
- React app, loading, PWA, HTTP and iPhone limits: [docs/agents/web.md](docs/agents/web.md)
- Record cabinet: shelf layout, sleeves, sync: [docs/agents/cabinet.md](docs/agents/cabinet.md)
- Discogs calls, rate limits, contract tests: [src/api/AGENTS.md](src/api/AGENTS.md)
- IndexedDB and localStorage: [src/db/AGENTS.md](src/db/AGENTS.md)
- Express server: [src/server/AGENTS.md](src/server/AGENTS.md)
- Sync document schema: [src/shared/AGENTS.md](src/shared/AGENTS.md)
- Any UI styling: [src/styles/AGENTS.md](src/styles/AGENTS.md)

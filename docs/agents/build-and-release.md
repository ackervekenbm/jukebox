# Build and release

For dependencies, tests, CI, the Docker image and the production host.

## Installs

Installs are **script-free**: `.npmrc` sets `ignore-scripts=true`.
`better-sqlite3` ships `prebuilds/<platform>.node`, so nothing needs compiling,
but npm would otherwise run its legacy implicit `node-gyp rebuild` on every
install (its lockfile metadata drops the package's `gypfile: false`), which
wants python3/make/g++ and discards the shipped binary. The Dockerfile relies on
this — keep the install toolchain-free. The consequence: a dependency that
genuinely needs an install/postinstall script cannot be added without revisiting
`.npmrc`; prefer packages that ship prebuilds or use optional platform packages
(esbuild does).

## Tests and CI

Tests sit next to the code they test (`foo.ts` → `foo.test.ts`). `src/test/`
holds only what tests share: the setup file, factories (`release`, `artist`,
`fakeRecord`), `http.ts` (`json`, `mockFetch` for a stubbed fetch) and the
Discogs fixtures. Use those rather than another local copy.

`npm run test:coverage` also prints a coverage summary and writes `coverage/index.html`.

CI runs the
`check` job (`npm ci && npm run build && npm test`) on every PR, and a green
`check` is required to merge, as is the Docker `smoke` job. There is no other
test suite.

## Dependabot

- Every `updates:` entry in `.github/dependabot.yml` assigns its PRs to
  `ackervekenbm` (`assignees`), so each Dependabot PR notifies the maintainer.
  Keep it on any entry you add.
- Security is separate from the weekly version updates: Dependabot
  vulnerability alerts and security updates are on (a security update opens
  its own PR, outside the weekly group, sub-dependencies included), and CodeQL
  runs as GitHub's default setup (repository settings, no workflow file).
- Dependabot majors stay **enabled** (we watch how often majors recur) — do not
  add `ignore` rules without the maintainer asking.
- One deliberate exception (issue #88): the `typescript` **major** is ignored in
  `.github/dependabot.yml` because TypeScript 7 (the native-compiler line) is
  outside typescript-eslint's `peer typescript <6.1.0` and would make the weekly
  group uninstallable. Patch/minor updates on the current line still land. Lift
  the ignore (and plan a deliberate TS6/7 migration) once typescript-eslint
  supports it.
- One `overrides` entry in `package.json` (issues #253, #266): `workbox-build`
  gets `glob@^14`, the first glob on `minimatch@^11` (GHSA-g3hv-75wg-m249).
  `workbox-build` (via `vite-plugin-pwa`) pins `glob@^11`, which only accepts
  the vulnerable `minimatch@^10`. Don't force `minimatch@11` under `glob@11`
  instead: that glob then matches nothing, the service worker precaches no app
  shell and offline launch breaks (#266; the smoke job now checks `sw.js`).
  Remove the override once `workbox-build` moves to a newer `glob`.

## Deployment (internal)

User-facing deployment guides live in `docs/deploy/` — one file per route, with
`docs/deploy/README.md` as the decision guide and the shared port/env contract.
This section is the maintainer-specific runbook: when a port, environment
variable, image tag, the Dockerfile or a workflow changes, update
`docs/deploy/` too (and the README pointer).

The production host is a Raspberry Pi running **OpenMediaVault**. Its real stack
files, ports, names and update schedule live in the maintainer's private
`homelab` repo: change them there, and never copy them here. One container, one
node process: it serves the static build, the API and the `/discogs` proxy.
The process runs as the image's unprivileged `node` user (uid 1000):
`docker-entrypoint.sh` starts as root only to hand `/app/data` to `node`
(files a root-run image or a restore left there) and then drops to it with
`su-exec`. The smoke job checks that the app runs as `node`, that a root-owned
volume (with a planted symlink, which must not be followed) is taken over and
boots, and that `--user 1000:1000` works.
The SQLite DB lives in `/app/data`, bind-mounted into the Compose plugin's *Data*
shared folder (`CHANGE_TO_COMPOSE_DATA_PATH/jukebox-data`). It holds the synced
cabinet documents, so treat that folder as persistent user data. Backups and
restores: `docs/deploy/operations.md#backups`.

The host must run a 64-bit OS: the image is `amd64`/`arm64` only and
`better-sqlite3` has no `armv7` prebuild. Keep that prerequisite, and the docs'
port/env/tag tables, in sync with the workflow matrix and the Dockerfile.

- Every `main` push with app paths re-builds the multi-arch image and pushes
  `ghcr.io/ackervekenbm/jukebox:latest` (see `.github/workflows/docker-build.yml`).
  Every PR runs a **smoke job** (no paths filter, so it can be required): build the image, boot
  it, poll `/api/health` and assert the PWA cache headers — the image only
  publishes when smoke passes. Publishing happens on `main` only: a manual
  (`workflow_dispatch`) run from another branch stops after smoke, so it can't
  overwrite `:latest`. The tag derives from `${{ github.repository }}`, so it
  follows repo renames.
- **GHCR pull.** The package is public, so the OMV plugin's **Pull** works
  anonymously. If a pull is ever denied, follow
  `docs/deploy/docker-image.md#if-a-pull-is-denied`; on this host the login
  user is `ackervekenbm`.
- **Route A — prebuilt image (production).** The stack is the one in
  `docs/deploy/openmediavault.md` (with its own host port): stack name
  `jukebox`, data in the *Data* shared folder, a `logging:` cap on the container
  log, plus the `proxy` network from `#caddy-on-omv` step 3. A merge deploys by
  itself with the host's scheduled update; sooner by hand: **Services → Compose
  → Files** → `jukebox` → **Pull** → **Up**.
- **Route B — build on the Pi** (e.g. local variants): `docs/deploy/from-source-docker.md`.
  It uses the repo's `docker-compose.yml`, which keeps its data in the named
  volume `jukebox_jukebox-data`, **not** in Route A's bind folder. Switching
  routes starts on an empty DB unless you copy `jukebox.db` across
  (`docs/deploy/operations.md#moving-between-routes`).
- **HTTPS / offline**: home-screen install works over plain HTTP, but offline
  launch needs HTTPS with a device-trusted cert. Production runs **Caddy in its
  own Compose stack** (`caddy`): a Caddy image built with the DuckDNS module, a
  wildcard Let's Encrypt certificate via the DNS-01 challenge, one `handle` block per app, and the
  shared external Docker network `proxy` (upstream `jukebox:3000`). The
  generic steps are `docs/deploy/openmediavault.md#caddy-on-omv` and
  `docs/deploy/https-and-offline.md#caddy-in-docker`. Keep `ports:` on the
  `jukebox` stack: devices without the right DNS still use plain HTTP.
  Tailscale remains the documented alternative.

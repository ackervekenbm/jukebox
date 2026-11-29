# Build stage
# Pinned by digest so builds are reproducible; Dependabot bumps it (docker ecosystem).
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS build
WORKDIR /app
ARG COMMIT_SHA
ARG BUILD_TIME
ARG GITHUB_REPOSITORY
COPY package.json package-lock.json .npmrc ./
# `.npmrc` turns dependency lifecycle scripts off, so npm's implicit
# `node-gyp rebuild` for better-sqlite3 (binding.gyp without an install script)
# never runs here — the client/server build needs no compiled dependency.
RUN npm ci --no-audit --no-fund
COPY . .
# Typecheck and lint (incl. the git-based header check) run in CI, not here.
RUN npm run build:client && npm run build:server

# Serve stage
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/app/data
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
# Script-free install (`.npmrc`): better-sqlite3 ships musl prebuilds, so the
# runtime binary comes straight out of the package and no python3/build-base
# toolchain has to be installed — or compiled away again — in this stage.
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
# The app runs as the image's unprivileged `node` user (uid 1000). The
# entrypoint starts as root only to hand the data folder to `node` (files a
# root-run image or restore left there), then drops to `node` with su-exec, a
# tiny static helper, not a build toolchain.
RUN apk add --no-cache su-exec && mkdir -p /app/data && chown node:node /app/data
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/jukebox-entrypoint
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1
ENTRYPOINT ["jukebox-entrypoint"]
CMD ["node", "dist-server/index.js"]

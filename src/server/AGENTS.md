# Server notes

- `src/server/` — Express API (TypeScript, skin-hq conventions: `tsx watch` in
  dev, `tsup` bundle in prod). `app.ts` = routes + static client + SPA fallback;
  `discogsProxy.ts` forwards `/discogs/*` (GET/HEAD with a token only,
  rate-limit headers passed through); `auth.ts` verifies `Authorization: Discogs token=…` via
  Discogs `/oauth/identity` (10-min in-memory memo, tokens never stored);
  `db.ts` = better-sqlite3 (WAL) with the `cabinet_docs` sync table. `config.ts`
  reads and checks every environment variable once, at startup. Tests for
  routes sit next to the server code (`src/server/*.test.ts`, node environment via
  a `// @vitest-environment node` first line, supertest + temp `DATA_DIR`).

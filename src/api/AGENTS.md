# API client notes

Discogs calls and the client side of the sync store (`sync.ts`, described in
[docs/agents/cabinet.md](../../docs/agents/cabinet.md)).

- `src/api/discogs.ts` — raw Discogs calls, ~60 req/min budget. Every call
  goes through the shared `discogsBudget` (`src/api/rateLimit.ts`): it reads
  `X-Discogs-Ratelimit-Remaining` from each answer, estimates how much of the
  moving minute has come back, and holds new requests before Discogs refuses
  them (background lookups keep a reserve of 10, so another device on the token
  doesn't push them into 429s and an opened record answers at once; requests
  the user waits for keep 2);
  a 429 pauses every caller for its `Retry-After` (or 5 s), and a refused token
  cancels the run's other lookups at once. Per-id lookups
  (`fetchEach`: master years, release notes) keep up to 6 in flight, start one
  every ~1.2 s, and report each result and progress as soon as it's back, so a
  slow or retried lookup only holds its own slot. `useDiscogsWait` turns a
  notable budget hold (a 429 pause, or a wait of 3 s or more) or 15 s without
  progress into a note on the progress text
  (sync banner, cabinet).
  All calls go through the same-origin `/discogs` proxy (vite dev forwards to
  the API server; the container runs it in Express) — the app must never call
  `api.discogs.com` cross-origin, because Discogs' 429s carry no CORS headers
  and the browser would mask throttling as an opaque CORS error.
- Discogs contract coverage — `scripts/refresh-discogs-fixtures.mjs` captures
  real payloads into `src/test/fixtures/discogs/` (`npm run fixtures`, needs
  `DISCOGS_TOKEN`). `src/api/discogs-contract.test.ts` replays them through the
  real parsers with `fetch` mocked (hermetic; skips when fixtures are absent),
  so `npm test` itself never touches the network. The nightly
  `discogs-contract` workflow refreshes fixtures on the runner with the
  `DISCOGS_TOKEN` secret and reruns the tests: red = Discogs changed a shape we
  parse (run `npm run fixtures`, fix the parser, commit the refreshed baseline).
  It commits nothing — the fixtures carry live, churning data (marketplace
  values, collection counts), so the committed copies are a frozen baseline for
  offline PR CI, not a mirror of the API.

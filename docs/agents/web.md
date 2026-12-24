# Web app

The React app in `src/`: what ties it together, and the limits of the platforms it runs on.

## Structure

- `src/App.tsx` — wires the app together: the account, the browse state
  (search, filters, folders, view and sort) and which overlay is open. Saved
  views live in `useSavedViews`, the open release (card, pressing stack or
  random pick) in `useReleaseDetail`; the header, toolbar, folder bar, sync
  states and settings overlay are their own components. Shared controls:
  `SegmentedControl` (view and sort switches) with `ARTIST_SORT_OPTIONS`.
  Settings ends with an **About** section from build-time constants
  (`vite.config.ts`, mirrored in `vitest.config.ts`, declared in
  `src/vite-env.d.ts`): `__BUILD_SHA__`, `__BUILD_TIME__`, `__REPO__` from the
  image build's args ("development build" without them) and `__LICENSE__`
  from `package.json`'s `license`.
- `src/hooks/useCollection.ts` — load orchestration: stale-while-revalidate.
  Content-first: the release grid commits to the UI immediately; master-year
  enrichment runs in the background, shown and saved every 25 answers: each new
  set of years redraws every card, and an interrupted run continues next time.
  Progress moves every second, so the lists (`ArtistSection`, `RecentList`) are
  memoised; keep the props they get stable.
- PWA via `vite-plugin-pwa`: app-shell precache + `album-art` runtime cache
  (500 entries, 30-day expiry). `vite.config.ts`. Cover answers are opaque, so a
  failed one can get cached too; `forgetBrokenCover` (`src/utils/storage.ts`)
  drops a cover that doesn't show, and the next view fetches it again.

## Platform caveats (important)

- Served over **plain HTTP on LAN** (the container). IndexedDB and
  localStorage work over HTTP, but these are **secure-context-only** and must
  be feature-detected with graceful degradation: `navigator.storage.*`,
  `navigator.storage.persist()`, and the `caches` Cache API.
- iPhone home-screen install works over HTTP via legacy `apple-*` meta tags;
  the service worker (and therefore **offline** launch) needs HTTPS.
- Release-detail scrolling lock sets overflow on BOTH `<html>` and `<body>`
  (`document.body` alone is unreliable on iOS).

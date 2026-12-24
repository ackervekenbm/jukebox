# Browser storage notes

- `src/db/database.ts` — one shared `openDB` connection for IndexedDB
  `vinyl-vault` (idb lib), seven stores: `collection` (1 row/username),
  `masterYears` (1 row), `collectionValue` (1 row/username), `releaseDetails`
  (unbounded tracklist cache — the app's main space grower), `listenLog`
  (random-pick history, capped at 200 entries/username), `cabinet` (one
  cabinet doc + revision/`dirty` flag per username) and `releaseSleeves`
  (release id → its notes text, for the gatefold check; kept for good). Bump
  `VERSION` there to invalidate caches after a shape change. Upgrades with
  other tabs open: `blocked` (an older tab holds the database) and `blocking`
  (a newer tab wants it; this one closes its connection) set a state that
  `useDatabaseState` turns into an app-wide banner. `src/db/collection.ts`,
  `src/db/listenLog.ts` and `src/db/cabinet.ts` are the typed store APIs;
  `settings.ts`, `views.ts`, `cabinetOptions.ts` and `picker.ts` in the same
  folder are the localStorage counterparts, all through `local.ts` (blocked
  storage never throws). "Clear everything" is `clearAllLocalData`
  (`src/db/wipe.ts`): it clears every IndexedDB store, every `vinyl-vault:`
  key and the album-art cache by walking what exists, so new stores and
  settings are covered without being listed.

# Record cabinet

The shelf-layout engine and the cabinet that syncs across devices. The synced
document itself is described in [src/shared/AGENTS.md](../../src/shared/AGENTS.md).

- `src/utils/cabinet.ts` — the shelf-layout engine (`planCabinet`): shelves
  sort exactly like the main view — always by artist (filing name), and inside
  an artist by the main view's Year or A–Z order (`CabinetSortMode` is
  `ArtistSortMode`), keeping artists together. It reuses the main view's sort
  rules (`compareReleases` / `sortYear` in `src/utils/collection.ts`:
  original year, undated last), so change ordering there, never in a second
  copy. A record credited to several artists is filed once, under the first.
  What a record physically is lives in `src/utils/physical.ts` (size class,
  discs, gatefold, shelf space); the planner only reads it.
  Size class (`sizeClassOf`) is judged per format of a release and only
  vinyl formats count: a vinyl format is 12" unless it states a smaller size,
  the largest wins (an LP with a bonus 7" is 12"; 10" and up to 12" is 10",
  smaller is 7"), a vinyl release with a "Box Set" format is a box set, and a
  release with no vinyl — CD, cassette, file, a 3" CD — is "other". Optionally
  it keeps the sizes on separate shelves: each size group (in `SIZE_CLASSES`
  order: 12", box sets, 10", 7", other) gets
  its own run of shelves (`shelfShares`). Without room for that, as few
  neighbouring groups as possible share a run (`groupRuns`), one after the
  other, so only the shelf between two sizes is mixed. Each shelf lists its
  records in that planned order (size group, artist, Year/A–Z), never
  re-sorted on its own, so the shelves read straight through. `allocate`
  tries each arrangement with an equal spread, a spread in proportion to shelf
  size and shelf by shelf, back-fills, and keeps the best: fewest unplaced,
  then fewest out of order, then (sizes kept apart) fewest mixed shelves, then
  the first listed (the equal spread, so a working layout doesn't move). The
  last candidate is the plain size-apart layout or size-skipping walk over
  every record, so no record ends up unplaced that it would place. Records
  bigger than every shelf are left out up front.
  Shelf space (`spaceUnitsOf`): one per disc of the release's largest
  vinyl size (2×LP = 2; a bonus 7" in an LP adds nothing), or 2 for a
  gatefold, whichever is larger. Gatefold detection (`mentionsGatefold`)
  reads only vinyl formats — their descriptions and free `text` — and
  else the release **notes**; it knows other languages (Klappcover, pochette
  ouvrante, …) and skips denials ("not a gatefold", "unlike the original
  gatefold") and gatefold items ("gatefold poster"). The collection listing
  has no notes, so `src/hooks/useGatefoldNotes.ts` fetches `/releases/{id}`
  (the shared `fetchEach` pool in `src/api/discogs.ts`, same pacing as
  master years; a 401/403 stops the whole run) for single vinyl discs the user
  hasn't decided, only while the cabinet is open and the collection has
  loaded. It caches the notes **text**, not a yes/no, so improving the
  detector needs no refetch; the release-detail screen stores notes too. The
  user's own call (`sleeves` in the synced doc, release id → boolean) wins
  over detection and is dropped when it agrees with it again; the server keeps
  the stored calls when an older client saves without the field.
  A last pass back-fills records that found no room into any
  space left, which can put them on an earlier shelf than their place in the
  order. Conflicts: size-mix (one for the cabinet, only when
  sizes are kept apart), artist-split (per size run when sizes are kept
  apart), out-of-order (back-filled records) and unplaced. Layout is fully
  automatic — there are no manual pins; the only per-record call besides the
  sleeve is "on display", which takes a copy
  off the shelves. Both calls live in the release detail, which a tap on a
  cabinet row opens; the rows themselves only show the record (#173).
- `describeLocation` (`src/utils/cabinet.ts`) words a record's place for the
  release detail: the shelf by position, a rough spot (thirds of the space used,
  not a record count) and its neighbours. It is shown only once the cabinet is
  `ready`, so an outdated copy never sends anyone to the wrong shelf.
- The cabinet starts without shelves (`defaultCabinet`) and counts as unused
  until there is one: the screen then shows only how to add a shelf, and the
  release detail has no "Record cabinet" section. Sleeve and display calls stay
  in the document when the last shelf goes, and show again with the next one.
- Record cabinet — `src/hooks/useCabinet.ts` orchestrates it (called in `App`,
  on while the cabinet or a release detail is open; the release-notes scan
  runs only with the cabinet open and at least one shelf): storage-first
  load from IndexedDB, debounced `PUT /api/sync/cabinet` when local changes are
  dirty (at once when the cabinet closes), and a 409 rebase-and-retry when the
  server copy moved. Pushes run one
  at a time, and a push only marks the cabinet clean when no edit happened
  while it was in flight (an edit counter), so a quick second edit is never
  lost. Each time it opens, the cabinet takes no edits (`ready`) until the
  server has answered: an edit to an outdated copy, or to a new device's starter
  cabinet, would replace the newer one there (#282). When that read fails a
  stored copy can be edited, the starter cabinet can't. A reset ("Clear
  everything") makes a push still in flight drop its answer, so it can't write
  the cabinet back. A busy or unreachable server or Discogs
  (`SyncError.retryable`: no answer, 429, 5xx) leaves the status `offline` and
  tries the push or the first read again after `Retry-After`
  (else `SYNC_RETRY_MS`); a refused token (401) is an `error` and is not
  retried. Shelf ids are unique: the
  schema rejects duplicates and loading repairs
  them (`withUniqueSlotIds`), since older clients numbered shelves by
  count. Building, rebasing and repairing the synced document are plain
  functions in `src/utils/cabinetModel.ts`. Client sync
  lives in `src/api/sync.ts`; the screen is `src/components/CabinetScreen.tsx`.
  Storage-first and local-wins are the invariants: browser data is the
  source of truth and the server copy is only the cross-device echo.

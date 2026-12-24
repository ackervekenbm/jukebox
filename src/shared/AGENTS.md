# Shared code notes

- `src/shared/cabinetDoc.ts` — zod schema + types for the sync document,
  imported by both server (validation) and client (types only, so zod never
  enters the browser bundle). Version 2 holds only what devices read back:
  `cabinets`, the layout `options` (in-artist order, sizes apart), the
  user's `sleeves` calls and the copies `displayed` elsewhere (instance
  ids, left out of the plan); each device plans placements
  itself. The server accepts version 2 only; a row stored as version 1 is
  handed out as stored, and the client re-saves it as version 2 on load.

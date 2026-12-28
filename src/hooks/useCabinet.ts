// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Cabinet, CabinetDoc, CabinetOptions, Slot } from '../shared/cabinetDoc'
import { etagForRevision } from '../shared/etag'
import type { DisplayRelease } from '../utils/collection'
import {
  planCabinet,
  sortInShelfOrder,
  type CabinetPlan,
  type CabinetSortMode,
} from '../utils/cabinet'
import { detectedGatefold, type SleeveFacts } from '../utils/physical'
import { useGatefoldNotes, type GatefoldScanProgress } from './useGatefoldNotes'
import { clearCabinet, getCabinet, putCabinet } from '../db/cabinet'
import {
  DEFAULT_CABINET_OPTIONS,
  loadCabinetOptions,
  saveCabinetOptions,
} from '../db/cabinetOptions'
import {
  DEFAULT_SHELF_CAPACITY,
  buildCabinetDoc,
  cabinetsOf,
  defaultCabinet,
  displayedOf,
  nextSlotId,
  optionsOf,
  rebaseCabinetDoc,
} from '../utils/cabinetModel'
import {
  fetchCabinet,
  pushCabinet,
  revisionFromEtag,
  SyncConflictError,
  SyncError,
} from '../api/sync'

/** How long edits settle before the cabinet is pushed to the server. */
export const PUSH_DEBOUNCE_MS = 800
const MAX_PUSH_ATTEMPTS = 3
/** Wait before retrying a busy or unreachable server, unless it says how long (Retry-After). */
export const SYNC_RETRY_MS = 30_000
const MAX_RETRY_MS = 10 * 60_000

/** How long to wait before trying again after `err`, or null when retrying won't help. */
function retryDelayFor(err: unknown): number | null {
  if (!(err instanceof SyncError) || !err.retryable) return null
  return Math.min(Math.max(err.retryAfterMs ?? SYNC_RETRY_MS, 1000), MAX_RETRY_MS)
}

export type CabinetStatus = 'local' | 'loading' | 'syncing' | 'synced' | 'offline' | 'error'

export interface UseCabinetArgs {
  username: string
  token: string | null
  releases: DisplayRelease[]
  /** The cabinet only loads and syncs while a screen that shows it is on. */
  enabled: boolean
  /** The collection has loaded (not enriching, no error); the gatefold scan waits for it. */
  collectionReady?: boolean
}

export interface RemovedSlot {
  slot: Slot
  index: number
}

export interface UseCabinetResult {
  cabinets: Cabinet[]
  cabinet: Cabinet
  options: CabinetOptions
  plan: CabinetPlan
  /** Copies on display elsewhere: they are left out of the plan. */
  displayed: DisplayRelease[]
  /** What is known about sleeves: release notes and the user's own calls. */
  sleeves: SleeveFacts
  /** The release-notes gatefold scan, null when idle. */
  gatefoldScan: GatefoldScanProgress | null
  /** Why the release-notes scan stopped early, else null. */
  gatefoldScanError: string | null
  status: CabinetStatus
  /**
   * The cabinet can be edited. False from the moment it opens until the server
   * has answered, as an edit to an outdated copy (or to the starter cabinet of
   * a new device) would replace the newer one there. When the server can't be
   * read, a stored copy can still be edited; the starter cabinet can't.
   */
  ready: boolean
  dirty: boolean
  error: string | null
  addSlot: (capacity?: number) => void
  updateSlot: (slotId: string, patch: Partial<Slot>) => void
  /** Removes a shelf and returns it with its position, so it can be put back. */
  removeSlot: (slotId: string) => RemovedSlot | null
  /** Puts a removed shelf back where it was. */
  restoreSlot: (removed: RemovedSlot) => void
  setSort: (sort: CabinetSortMode) => void
  setSeparateSizeClasses: (separate: boolean) => void
  /** Flip a record between gatefold and standard sleeve, overriding detection. */
  toggleGatefold: (display: DisplayRelease) => void
  /** Takes a copy off the shelves to be on display, or puts it back. */
  toggleDisplayed: (display: DisplayRelease) => void
  retry: () => void
  reset: () => Promise<void>
}

export function useCabinet({
  username,
  token,
  releases,
  enabled,
  collectionReady = true,
}: UseCabinetArgs): UseCabinetResult {
  const [cabinets, setCabinets] = useState<Cabinet[]>(() => [defaultCabinet()])
  const [overrides, setOverrides] = useState<Record<string, boolean>>({})
  const [options, setOptions] = useState<CabinetOptions>(() => loadCabinetOptions())
  const [displayedIds, setDisplayedIds] = useState<number[]>([])
  const [revision, setRevision] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [status, setStatus] = useState<CabinetStatus>('local')
  const [error, setError] = useState<string | null>(null)
  // Set after a busy or unreachable server: when to push again, or reload the server copy.
  const [pushRetry, setPushRetry] = useState<number | null>(null)
  const [reloadRetry, setReloadRetry] = useState<number | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  // Keyed by account, so switching never leaves the next one ready too early.
  const [readyFor, setReadyFor] = useState<string | null>(null)
  const ready = enabled && readyFor === username

  const {
    notes,
    progress: gatefoldScan,
    error: gatefoldScanError,
  } = useGatefoldNotes({
    releases,
    token,
    enabled,
    // Without shelves nothing reads the notes, so don't spend Discogs calls on them.
    paused: !collectionReady || cabinets[0].slots.length === 0,
    overrides,
  })
  const sleeves = useMemo<SleeveFacts>(() => ({ notes, overrides }), [notes, overrides])

  const cabinet = cabinets[0]
  const [displayed, onShelves] = useMemo(() => {
    const ids = new Set(displayedIds)
    return [
      sortInShelfOrder(
        releases.filter((record) => ids.has(record.instanceId)),
        options.sort,
      ),
      releases.filter((record) => !ids.has(record.instanceId)),
    ]
  }, [releases, displayedIds, options.sort])
  // Off, nothing reads the plan; skip laying out the whole collection.
  const plan = useMemo(
    () => planCabinet({ releases: enabled ? onShelves : [], cabinet, options, sleeves }),
    [enabled, onShelves, cabinet, options, sleeves],
  )
  const doc = useMemo(
    () => buildCabinetDoc(cabinets, overrides, options, displayedIds),
    [cabinets, overrides, options, displayedIds],
  )

  // Detection can only be checked against the live facts, so the toggle reads
  // them through a ref rather than closing over a stale copy.
  const sleevesRef = useRef(sleeves)
  useEffect(() => {
    sleevesRef.current = sleeves
  }, [sleeves])

  // Debounced pushes and retries read the live copies through this ref.
  const live = useRef({ token, revision, doc, dirty, ready })
  useEffect(() => {
    live.current = { token, revision, doc, dirty, ready }
  }, [token, revision, doc, dirty, ready])

  // This browser's copy couldn't be read. It may hold edits that never reached
  // the server, so the server's copy isn't written over it; a new edit is.
  const storedUnread = useRef(false)

  const persist = useCallback(
    (nextDoc: CabinetDoc, nextRevision: number, nextDirty: boolean) => {
      if (!username || (storedUnread.current && !nextDirty)) return
      storedUnread.current = false
      void putCabinet({ username, doc: nextDoc, revision: nextRevision, dirty: nextDirty })
    },
    [username],
  )

  // Every local edit bumps this, so a push can tell whether the cabinet moved
  // on while it was in flight.
  const edits = useRef(0)
  const edited = useCallback(() => {
    edits.current++
    setDirty(true)
  }, [])

  // "Clear everything" and an account change bump this; a push that started
  // before it must not write its answer into the cabinet that is there now.
  const resets = useRef(0)

  /** A push was asked for while another is in flight; see `push`. */
  const queued = useRef(false)

  /**
   * Pushes a document, rebasing and retrying while the server reports a newer
   * revision. Gives up after a few rounds so a rebase loop cannot spin.
   *
   * An edit made while the push is in flight must not be lost: the push only
   * marks the cabinet clean when nothing changed meanwhile, and a rebase
   * builds on the latest local copy rather than the one it sent.
   */
  const pushOnce = useCallback(
    async (startDoc: CabinetDoc, startRevision: number): Promise<void> => {
      const authToken = live.current.token
      if (!authToken) {
        setStatus('local')
        return
      }
      setStatus('syncing')
      const editsAtStart = edits.current
      const resetsAtStart = resets.current
      let nextDoc = startDoc
      let nextRevision = startRevision

      for (let attempt = 0; attempt < MAX_PUSH_ATTEMPTS; attempt++) {
        try {
          const result = await pushCabinet(authToken, nextDoc, etagForRevision(nextRevision))
          if (resets.current !== resetsAtStart) return
          const savedRevision = revisionFromEtag(result.etag, nextRevision + 1)
          setRevision(savedRevision)
          // A push queued behind this one must start from the saved revision.
          live.current = { ...live.current, revision: savedRevision }
          setError(null)
          setPushRetry(null)
          if (edits.current === editsAtStart) {
            setDirty(false)
            setStatus('synced')
            persist(nextDoc, savedRevision, false)
            // Closing meanwhile asked for this same edit; a second push could
            // replace what another device saves in between.
            queued.current = false
          } else {
            // Newer edits are waiting; they stay dirty and get their own push.
            persist(live.current.doc, savedRevision, true)
          }
          return
        } catch (err) {
          if (resets.current !== resetsAtStart) return
          if (err instanceof SyncConflictError) {
            const base = edits.current === editsAtStart ? nextDoc : live.current.doc
            nextDoc = rebaseCabinetDoc(base)
            nextRevision = revisionFromEtag(err.etag, nextRevision)
            setCabinets(nextDoc.cabinets)
            setOverrides(nextDoc.sleeves ?? {})
            setOptions(optionsOf(nextDoc, DEFAULT_CABINET_OPTIONS))
            setDisplayedIds(displayedOf(nextDoc))
            setRevision(nextRevision)
            persist(nextDoc, nextRevision, true)
            continue
          }
          setError(err instanceof Error ? err.message : 'Sync failed')
          const delay = retryDelayFor(err)
          setStatus(delay === null ? 'error' : 'offline')
          setPushRetry(delay)
          return
        }
      }

      setStatus('error')
      setError('Could not reconcile the cabinet with the server')
    },
    [persist],
  )

  // One push at a time: a push asked for while another is in flight waits for
  // it, then sends the latest local copy from the revision it saved.
  const inFlight = useRef<Promise<void> | null>(null)
  // The account can change meanwhile; a waiting push belongs to the current one.
  const latestPushOnce = useRef(pushOnce)
  useEffect(() => {
    latestPushOnce.current = pushOnce
  }, [pushOnce])
  const push = useCallback(
    async (startDoc: CabinetDoc, startRevision: number): Promise<void> => {
      if (inFlight.current) {
        queued.current = true
        return
      }
      const run = async () => {
        try {
          await pushOnce(startDoc, startRevision)
          while (queued.current) {
            queued.current = false
            await latestPushOnce.current(live.current.doc, live.current.revision)
          }
        } finally {
          // Here and not in a later step: a push asked for in between would never be sent.
          inFlight.current = null
        }
      }
      inFlight.current = run()
      await inFlight.current
    },
    [pushOnce],
  )

  useEffect(() => {
    if (!enabled || !username) return
    let cancelled = false

    void (async () => {
      const editsAtStart = edits.current
      // Read again after being offline: what's on screen is the newest copy.
      const onScreen = live.current.ready ? live.current : null
      if (!onScreen) storedUnread.current = false
      const stored =
        onScreen ??
        (await getCabinet(username).catch(() => getCabinet(username)).catch((err: unknown) => {
          console.warn('[cabinet] could not read the stored copy', err)
          storedUnread.current = true
          return null
        }))
      // The newest edits may then be only on screen, as with a push still queued
      // when storage is full: let it finish before replacing them.
      if (storedUnread.current || queued.current) await inFlight.current
      if (cancelled) return
      if (onScreen) {
        // Nothing to restore.
      } else if (stored) {
        setCabinets(cabinetsOf(stored.doc))
        setOverrides(stored.doc.sleeves ?? {})
        setOptions((current) => optionsOf(stored.doc, current))
        setDisplayedIds(displayedOf(stored.doc))
        setRevision(stored.revision)
        setDirty(stored.dirty)
      } else {
        setCabinets([defaultCabinet()])
        setOverrides({})
        setDisplayedIds([])
        setRevision(0)
        setDirty(false)
      }

      // A refusal from before, such as of an old token, says nothing about this read.
      setError(null)
      if (!token) {
        setStatus('local')
        setReadyFor(username)
        return
      }
      setStatus((current) => (current === 'offline' ? current : 'loading'))

      try {
        const remote = await fetchCabinet(token)
        if (cancelled) return
        setReloadRetry(null)
        setReadyFor(username)
        // Edited since, while offline: that edit is on its way to the server
        // (local wins), so this answer must not replace it.
        if (stored && edits.current !== editsAtStart) return
        const remoteRevision = revisionFromEtag(remote.etag, 0)

        // Local edits win, and a server without a copy gets this device's, but
        // not a starter cabinet nobody touched (never synced: revision 0).
        if (stored && (stored.dirty || (!remote.doc && stored.revision > 0))) {
          const rebased = rebaseCabinetDoc({ ...stored.doc, cabinets: cabinetsOf(stored.doc) })
          setCabinets(rebased.cabinets)
          setOverrides(rebased.sleeves ?? {})
          setOptions(optionsOf(rebased, DEFAULT_CABINET_OPTIONS))
          setDisplayedIds(displayedOf(rebased))
          // A clean copy keeps its revision until it is uploaded, so a retry
          // still knows it from the starter cabinet.
          if (stored.dirty) setRevision(remoteRevision)
          await push(rebased, remoteRevision)
          return
        }
        if (!remote.doc) {
          setStatus('synced')
          return
        }
        // Edits to the starter cabinet were never this account's.
        setDirty(false)
        // A copy saved before options synced gets this device's, once.
        if (!remote.doc.options) {
          const upgraded = rebaseCabinetDoc({ ...remote.doc, cabinets: cabinetsOf(remote.doc) })
          setCabinets(upgraded.cabinets)
          setOverrides(upgraded.sleeves ?? {})
          setOptions(optionsOf(upgraded, DEFAULT_CABINET_OPTIONS))
          setDisplayedIds(displayedOf(upgraded))
          setRevision(remoteRevision)
          await push(upgraded, remoteRevision)
          return
        }
        setCabinets(cabinetsOf(remote.doc))
        setOverrides(remote.doc.sleeves ?? {})
        setOptions(remote.doc.options)
        setDisplayedIds(displayedOf(remote.doc))
        setRevision(remoteRevision)
        setStatus('synced')
        persist(remote.doc, remoteRevision, false)
      } catch (err) {
        if (cancelled) return
        if (stored) setReadyFor(username)
        const delay = retryDelayFor(err)
        if (delay === null) {
          // Refused (a revoked token): retrying won't help, so say why.
          setStatus('error')
          setError(err instanceof Error ? err.message : 'Sync failed')
        } else {
          setStatus('offline')
          setReloadRetry(delay)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [enabled, username, token, persist, push, loadAttempt])

  // Another account's saves stop here. Its unsynced edits stay in its own stored
  // copy, for when it is back.
  useEffect(
    () => () => {
      resets.current++
      queued.current = false
      setPushRetry(null)
    },
    [username],
  )

  useEffect(() => {
    if (enabled || readyFor === null) return
    // Closing sends a waiting edit at once. Kept for the next opening, it would
    // then replace what another device saved in the meantime.
    if (dirty && readyFor === username) void push(live.current.doc, live.current.revision)
    // Every opening waits for the server again: another device may have saved since.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReadyFor(null)
  }, [enabled, readyFor, username, dirty, push])

  // "Offline — will retry" means it: try the save or the first read again later.
  useEffect(() => {
    if (pushRetry === null || !enabled || !ready) return
    const timer = setTimeout(() => {
      setPushRetry(null)
      void push(live.current.doc, live.current.revision)
    }, pushRetry)
    return () => clearTimeout(timer)
  }, [pushRetry, enabled, ready, push])

  useEffect(() => {
    if (reloadRetry === null || !enabled) return
    const timer = setTimeout(() => {
      setReloadRetry(null)
      setLoadAttempt((n) => n + 1)
    }, reloadRetry)
    return () => clearTimeout(timer)
  }, [reloadRetry, enabled])

  useEffect(() => {
    if (!dirty || !enabled || !ready) return
    const timer = setTimeout(() => {
      void push(live.current.doc, live.current.revision)
    }, PUSH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [dirty, doc, enabled, ready, push])

  useEffect(() => {
    if (!dirty || !enabled || !username || !ready) return
    persist(doc, revision, true)
  }, [dirty, enabled, doc, revision, username, ready, persist])

  const addSlot = useCallback((capacity?: number) => {
    setCabinets((current) => {
      const first = current[0]
      const cap =
        typeof capacity === 'number' && Number.isFinite(capacity) && capacity > 0
          ? Math.max(1, Math.round(capacity))
          : DEFAULT_SHELF_CAPACITY
      // The label is stored for the sync schema; the screen numbers shelves by
      // position instead.
      return [
        {
          ...first,
          slots: [
            ...first.slots,
            {
              id: nextSlotId(first.slots),
              label: `Shelf ${first.slots.length + 1}`,
              capacity: cap,
            },
          ],
        },
        ...current.slice(1),
      ]
    })
    edited()
  }, [edited])

  const updateSlot = useCallback((slotId: string, patch: Partial<Slot>) => {
    setCabinets((current) =>
      current.map((entry, index) =>
        index === 0
          ? {
              ...entry,
              slots: entry.slots.map((slot) =>
                slot.id === slotId ? { ...slot, ...patch, id: slot.id } : slot,
              ),
            }
          : entry,
      ),
    )
    edited()
  }, [edited])

  const removeSlot = useCallback(
    (slotId: string): RemovedSlot | null => {
      const index = cabinets[0].slots.findIndex((slot) => slot.id === slotId)
      if (index < 0) return null
      const removed = { slot: cabinets[0].slots[index], index }
      setCabinets((current) => {
        const first = current[0]
        return [
          { ...first, slots: first.slots.filter((slot) => slot.id !== slotId) },
          ...current.slice(1),
        ]
      })
      edited()
      return removed
    },
    [cabinets, edited],
  )

  const restoreSlot = useCallback(
    ({ slot, index }: RemovedSlot) => {
      setCabinets((current) => {
        const first = current[0]
        // A shelf added since may have taken the id; the restored one then gets
        // a fresh one, so two shelves never share an id.
        const restored = first.slots.some((existing) => existing.id === slot.id)
          ? { ...slot, id: nextSlotId(first.slots) }
          : slot
        const slots = [...first.slots]
        slots.splice(Math.min(index, slots.length), 0, restored)
        return [{ ...first, slots }, ...current.slice(1)]
      })
      edited()
    },
    [edited],
  )

  const setSort = useCallback((sort: CabinetSortMode) => {
    setOptions((current) => {
      const next = { ...current, sort }
      saveCabinetOptions(next)
      return next
    })
    edited()
  }, [edited])

  const setSeparateSizeClasses = useCallback((separateSizeClasses: boolean) => {
    setOptions((current) => {
      const next = { ...current, separateSizeClasses }
      saveCabinetOptions(next)
      return next
    })
    edited()
  }, [edited])

  const toggleGatefold = useCallback(
    (display: DisplayRelease) => {
      const id = String(display.id)
      // Detection only needs the notes, which the ref holds; the overrides are
      // read from the updater so two quick toggles can't read a stale copy.
      const detected = detectedGatefold(display, { notes: sleevesRef.current.notes })
      setOverrides((current) => {
        const next = !(current[id] ?? detected)
        const updated = { ...current }
        // Agreeing with detection drops the call, so a later fix on Discogs
        // (or in the notes scan) still reaches this record.
        if (next === detected) delete updated[id]
        else updated[id] = next
        return updated
      })
      edited()
    },
    [edited],
  )

  const toggleDisplayed = useCallback(
    (display: DisplayRelease) => {
      setDisplayedIds((current) =>
        current.includes(display.instanceId)
          ? current.filter((id) => id !== display.instanceId)
          : [...current, display.instanceId],
      )
      edited()
    },
    [edited],
  )

  const retry = useCallback(() => {
    setError(null)
    if (!ready || !dirty) {
      // No edits of this account to push: read the server again instead.
      setLoadAttempt((n) => n + 1)
      return
    }
    void push(live.current.doc, live.current.revision)
  }, [push, ready, dirty])

  const reset = useCallback(async () => {
    resets.current++
    queued.current = false
    setPushRetry(null)
    setReloadRetry(null)
    if (username) await clearCabinet(username)
    setCabinets([defaultCabinet()])
    setOverrides({})
    setOptions({ ...DEFAULT_CABINET_OPTIONS })
    setDisplayedIds([])
    setRevision(0)
    setDirty(false)
    setReadyFor(null)
    setStatus('local')
    setError(null)
  }, [username])

  return {
    cabinets,
    cabinet,
    options,
    plan,
    displayed,
    sleeves,
    gatefoldScan,
    gatefoldScanError,
    status,
    ready,
    dirty,
    error,
    addSlot,
    updateSlot,
    removeSlot,
    restoreSlot,
    setSort,
    setSeparateSizeClasses,
    toggleGatefold,
    toggleDisplayed,
    retry,
    reset,
  }
}

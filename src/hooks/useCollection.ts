// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import type { Settings } from '../db/settings'
import { getCachedCollection, setCachedCollection, getMasterYears, setMasterYears } from '../db/collection'
import { clearAllLocalData } from '../db/wipe'
import {
  fetchCollection,
  fetchFolders,
  fetchMasterYears,
  type CollectionResult,
  type MasterYears,
} from '../api/discogs'
import type { DiscogsCollectionFolder, DiscogsCollectionRelease } from '../types/discogs'

export type Status = 'idle' | 'loading' | 'error'
export type SyncPhase = 'collection' | 'years'

export interface SyncProgress {
  phase: SyncPhase
  loaded: number
  total: number
}

/** Years are shown and saved every so many answers: about twice a minute at the lookups' pace. */
const YEARS_BATCH = 25

/** Full or broken browser storage only costs the local copy, never the sync. */
function warnNotStored(err: unknown) {
  console.warn('[collection] could not store the synced data', err)
}

interface UseCollectionResult {
  releases: DiscogsCollectionRelease[]
  folders: DiscogsCollectionFolder[]
  masterYears: MasterYears
  status: Status
  error: string | null
  progress: SyncProgress | null
  fetchedAt: number | null
  refresh: () => void
  wipeCache: () => Promise<void>
}

export function useCollection(settings: Settings | null): UseCollectionResult {
  const [releases, setReleases] = useState<DiscogsCollectionRelease[]>([])
  const [folders, setFolders] = useState<DiscogsCollectionFolder[]>([])
  const [masterYears, setMasterYearsState] = useState<MasterYears>({})
  const [status, setStatus] = useState<Status>('idle')
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<SyncProgress | null>(null)
  const [fetchedAt, setFetchedAt] = useState<number | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  // Account identity, independent of preference fields like theme. Effects key
  // on this so appearance-only settings changes don't re-fetch the collection.
  const account = useMemo(
    () =>
      settings ? { username: settings.username, token: settings.token } : null,
    // Intentionally only the account fields: preference changes (e.g. theme)
    // must not change the memo identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings?.username, settings?.token],
  )

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const load = useCallback(async (account: Pick<Settings, 'username' | 'token'>) => {
    const controller = new AbortController()
    abortRef.current?.abort()
    abortRef.current = controller

    setError(null)
    setProgress(null)

    // Attempt to show cache immediately (stale-while-revalidate)
    try {
      const [cached, years] = await Promise.all([
        getCachedCollection(account.username),
        getMasterYears(),
      ])
      if (controller.signal.aborted) return
      if (cached) {
        setReleases(cached.releases)
        setFolders(cached.folders ?? [])
        setStatus('idle')
        setFetchedAt(cached.fetchedAt)
      }
      setMasterYearsState(years)
    } catch {
      // ignore cache read errors
    }

    setStatus('loading')

    try {
      const folders = await fetchFolders(account.username, account.token, controller.signal)
      if (controller.signal.aborted) return

      const result: CollectionResult = await fetchCollection(
        account.username,
        account.token,
        (p) => {
          if (!controller.signal.aborted) setProgress({ phase: 'collection', ...p })
        },
        controller.signal,
      )

      if (controller.signal.aborted) return

      // Content-first: show the collection immediately, then enrich original
      // release years in the background so a slow master step never blocks the
      // first paint. `status` stays 'loading' so the sync banner shows the year
      // progress while the grid is already interactive.
      setReleases(result.releases)
      // With the records, or a new folder would look empty until they are in.
      setFolders(folders)
      setFetchedAt(Date.now())
      await setCachedCollection(account.username, {
        username: account.username,
        fetchedAt: Date.now(),
        releases: result.releases,
        items: result.items,
        folders,
      }).catch(warnNotStored)

      const masterIds = [
        ...new Set(
          result.releases
            .map((r) => r.basic_information?.master_id)
            // 0 is Discogs' "no master linked" marker, not a real id: those
            // releases have no original year to fetch and fall back to their
            // pressing year, so never request /masters/0.
            .filter((id): id is number => typeof id === 'number' && id > 0),
        ),
      ]

      const knownYears = await getMasterYears().catch(() => ({} as MasterYears))
      const missing = masterIds.filter((id) => !(id in knownYears))

      if (missing.length > 0) {
        let mergedYears = { ...knownYears }
        let waiting = 0
        try {
          const fetched = await fetchMasterYears(
            missing,
            account.token,
            (loaded, total) => {
              if (!controller.signal.aborted) setProgress({ phase: 'years', loaded, total })
            },
            controller.signal,
            (id, year) => {
              if (controller.signal.aborted) return
              // New object each time so the state change is picked up.
              mergedYears = { ...mergedYears, [id]: year }
              if (++waiting < YEARS_BATCH) return
              waiting = 0
              // Every new set of years redraws all cards, which a big
              // collection can't afford for each answer.
              setMasterYearsState(mergedYears)
              // A big collection takes an hour of lookups; keep what's in, so
              // a closed tab picks up from here instead of starting over.
              setMasterYears(mergedYears).catch(warnNotStored)
            },
          )
          mergedYears = { ...knownYears, ...fetched }
        } catch (err) {
          if (controller.signal.aborted) return
          if (err instanceof DOMException && err.name === 'AbortError') return
          // Year enrichment is a progressive nicety, not a hard failure:
          // keep whatever already streamed in and finish loading.
        }

        if (controller.signal.aborted) return
        setMasterYearsState(mergedYears)
        await setMasterYears(mergedYears).catch(warnNotStored)
      }

      if (controller.signal.aborted) return
      setProgress(null)
      setStatus('idle')
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof DOMException && err.name === 'AbortError') return

      const message = err instanceof Error ? err.message : 'Unknown error occurred.'
      setProgress(null)
      setError(message)
      setStatus('error')
    }
  }, [])

  /** Empties what the screens hold of an account's collection. */
  const clear = useCallback(() => {
    setReleases([])
    setFolders([])
    setMasterYearsState({})
    setFetchedAt(null)
    setStatus('idle')
    setError(null)
    setProgress(null)
  }, [])

  const refresh = useCallback(() => {
    if (!account) return
    void load(account)
  }, [account, load])

  const wipeCache = useCallback(async () => {
    if (!account) return
    // "Clear everything": stop any sync still in flight, so it can't write the
    // collection back, then clear all of the app's browser storage.
    abortRef.current?.abort()
    await clearAllLocalData()
    clear()
  }, [account, clear])

  // Load on mount and when the account changes.
  useEffect(() => {
    // Another account's records must never stay on screen while this one loads
    // (or fails to); its own cached copy is back a moment later.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    clear()
    if (account) void load(account)
    // Intentionally keyed on the account, not the whole settings object, so
    // preference-only changes (e.g. the UI theme) don't re-fetch the whole
    // collection. load() itself is stable.
  }, [account, load, clear])

  return { releases, folders, masterYears, status, error, progress, fetchedAt, refresh, wipeCache }
}
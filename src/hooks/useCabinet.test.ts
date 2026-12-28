// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import * as store from '../db/cabinet'
import * as syncApi from '../api/sync'
import type { CabinetDoc } from '../shared/cabinetDoc'
import { PUSH_DEBOUNCE_MS, SYNC_RETRY_MS, useCabinet } from './useCabinet'
import {
  buildCabinetDoc,
  defaultCabinet,
  nextSlotId,
  rebaseCabinetDoc,
  withUniqueSlotIds,
} from '../utils/cabinetModel'
import { fakeRecord } from '../test/factories'

// The release-notes scan has its own tests; here it reports whatever notes the
// test sets, and never touches the network.
const scan = vi.hoisted(() => ({ notes: {} as Record<string, string>, paused: [] as boolean[] }))
vi.mock('./useGatefoldNotes', () => ({
  useGatefoldNotes: ({ paused }: { paused: boolean }) => {
    scan.paused.push(paused)
    return { notes: scan.notes, progress: null, error: null }
  },
}))

const release = (artist: string, title: string) => fakeRecord({ artist, title, year: 2000 })

function docWith(cabinetName: string): CabinetDoc {
  return {
    schemaVersion: 2,
    cabinets: [{ id: 'main', name: cabinetName, slots: [{ id: 'slot-1', label: 'A', capacity: 40 }] }],
    sleeves: {},
    options: { sort: 'chronological', separateSizeClasses: false },
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

const releases = [release('A', 'One'), release('B', 'Two')]

const useIt = (overrides: Partial<Parameters<typeof useCabinet>[0]> = {}) =>
  useCabinet({ username: 'alice', token: 'tok', releases, enabled: true, ...overrides })

/** A cabinet starts empty; most tests need shelves to work with. */
const addTwoShelves = (result: { current: ReturnType<typeof useCabinet> }) =>
  act(() => {
    result.current.addSlot()
    result.current.addSlot()
  })

beforeEach(() => {
  vi.restoreAllMocks()
  scan.notes = {}
  scan.paused = []
})

afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

describe('helpers', () => {
  it('starts without shelves', () => {
    expect(defaultCabinet()).toEqual({ id: 'main', name: 'Record Cabinet', slots: [] })
  })

  it('gives a new shelf an id no other shelf has', () => {
    const slot = (id: string) => ({ id, label: id, capacity: 75 })
    expect(nextSlotId([])).toBe('slot-1')
    expect(nextSlotId([slot('slot-1'), slot('slot-2')])).toBe('slot-3')
    // slot-2 was removed: counting shelves would hand out slot-3 a second time.
    expect(nextSlotId([slot('slot-1'), slot('slot-3')])).toBe('slot-4')
  })

  it('syncs only the shelves, options and sleeve calls, not where each record goes', () => {
    const cabinet = defaultCabinet()
    const doc = buildCabinetDoc([cabinet], { '7': true })
    expect(Object.keys(doc).sort()).toEqual([
      'cabinets',
      'displayed',
      'options',
      'schemaVersion',
      'sleeves',
      'updatedAt',
    ])
    expect(doc.schemaVersion).toBe(2)
    expect(doc.cabinets).toEqual([cabinet])
    expect(doc.sleeves).toEqual({ '7': true })
  })

  it('keeps the local cabinet after a sync conflict', () => {
    const local = docWith('Local')
    const rebased = rebaseCabinetDoc({ ...local, sleeves: { '3': false } })
    expect(rebased.cabinets).toEqual(local.cabinets)
    expect(rebased.sleeves).toEqual({ '3': false })
  })

})

describe('useCabinet', () => {
  it('shows the stored cabinet without waiting for the network', async () => {
    vi.spyOn(store, 'getCabinet').mockResolvedValue({
      username: 'alice',
      doc: docWith('Cached'),
      revision: 4,
      dirty: false,
    })
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })

    const { result } = renderHook(() => useIt())

    await waitFor(() => expect(result.current.cabinet.name).toBe('Cached'))
  })

  it('adopts the server copy when the local one is clean', async () => {
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: docWith('From server'), etag: '"r3"' })

    const { result } = renderHook(() => useIt())

    await waitFor(() => expect(result.current.cabinet.name).toBe('From server'))
    expect(result.current.status).toBe('synced')
  })

  it('takes the layout options from the server copy', async () => {
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    const remote = { ...docWith('x'), options: { sort: 'byName', separateSizeClasses: true } } as const
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: remote, etag: '"r3"' })

    const { result } = renderHook(() => useIt())

    await waitFor(() => expect(result.current.options).toEqual(remote.options))
  })

  it('pushes this device\'s options to a server copy saved before they synced', async () => {
    localStorage.setItem(
      'vinyl-vault:cabinet-options',
      JSON.stringify({ sort: 'byName', separateSizeClasses: true }),
    )
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    const old = docWith('Old')
    delete old.options
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: old, etag: '"r3"' })
    const pushSpy = vi.spyOn(syncApi, 'pushCabinet').mockResolvedValue({ doc: old, etag: '"r4"' })

    const { result } = renderHook(() => useIt())

    await waitFor(() => expect(result.current.status).toBe('synced'))
    expect(pushSpy.mock.calls[0][1].options).toEqual({ sort: 'byName', separateSizeClasses: true })
    expect(pushSpy.mock.calls[0][1].cabinets[0].name).toBe('Old')
  })

  it('syncs a change to the layout options', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    const pushSpy = vi
      .spyOn(syncApi, 'pushCabinet')
      .mockResolvedValue({ doc: docWith('x'), etag: '"r1"' })

    const { result } = renderHook(() => useIt())
    await act(async () => {})

    act(() => result.current.setSeparateSizeClasses(true))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })

    expect(pushSpy.mock.calls[0][1].options?.separateSizeClasses).toBe(true)
  })

  it('takes a copy on display off the shelves, and syncs it', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    const pushSpy = vi
      .spyOn(syncApi, 'pushCabinet')
      .mockResolvedValue({ doc: docWith('x'), etag: '"r1"' })

    const { result } = renderHook(() => useIt())
    await act(async () => {})
    addTwoShelves(result)
    expect(result.current.plan.placements[releases[0].key]).toBeDefined()

    act(() => result.current.toggleDisplayed(releases[0]))
    expect(result.current.displayed).toEqual([releases[0]])
    expect(result.current.plan.placements[releases[0].key]).toBeUndefined()
    expect(result.current.plan.unplaced).not.toContain(releases[0])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })
    expect(pushSpy.mock.calls[0][1].displayed).toEqual([releases[0].instanceId])

    act(() => result.current.toggleDisplayed(releases[0]))
    expect(result.current.displayed).toEqual([])
    expect(result.current.plan.placements[releases[0].key]).toBeDefined()
  })

  it('restores the copies on display from the server copy', async () => {
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    const remote = { ...docWith('x'), displayed: [releases[1].instanceId] }
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: remote, etag: '"r3"' })

    const { result } = renderHook(() => useIt())

    await waitFor(() => expect(result.current.displayed).toEqual([releases[1]]))
  })

  it('reports offline when the server cannot be reached, and reads it again later', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    const fetchSpy = vi
      .spyOn(syncApi, 'fetchCabinet')
      .mockRejectedValueOnce(new syncApi.SyncError("Can't reach the server.", 0))
      .mockResolvedValue({ doc: docWith('From the server'), etag: '"r2"' })

    const { result } = renderHook(() => useIt())
    await act(async () => {})
    expect(result.current.status).toBe('offline')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_RETRY_MS)
    })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(result.current.status).toBe('synced')
    expect(result.current.cabinet.name).toBe('From the server')
  })

  it('says why when the server refuses the token, and does not retry', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    const fetchSpy = vi
      .spyOn(syncApi, 'fetchCabinet')
      .mockRejectedValue(new syncApi.SyncError('Discogs refused the token. Check it in Settings.', 401))

    const { result } = renderHook(() => useIt())
    await act(async () => {})
    expect(result.current.status).toBe('error')
    expect(result.current.error).toMatch(/Check it in Settings/)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_RETRY_MS * 2)
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('drops the refusal once a new token is accepted', async () => {
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(syncApi, 'fetchCabinet')
      .mockRejectedValueOnce(new syncApi.SyncError('Discogs refused the token. Check it in Settings.', 401))
      .mockResolvedValue({ doc: null, etag: '"r0"' })

    const { result, rerender } = renderHook((props: { token: string }) => useIt(props), {
      initialProps: { token: 'old' },
    })
    await waitFor(() => expect(result.current.error).toMatch(/Check it in Settings/))

    rerender({ token: 'new' })
    await waitFor(() => expect(result.current.status).toBe('synced'))
    expect(result.current.error).toBeNull()
  })

  it('pushes again after the wait a busy server asked for', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    const pushSpy = vi
      .spyOn(syncApi, 'pushCabinet')
      .mockRejectedValueOnce(new syncApi.SyncError('Discogs is busy. Trying again shortly.', 429, 5000))
      .mockResolvedValue({ doc: docWith('x'), etag: '"r1"' })

    const { result } = renderHook(() => useIt())
    await act(async () => {})
    act(() => result.current.addSlot())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })
    expect(result.current.status).toBe('offline')
    expect(result.current.error).toMatch(/busy/)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4999)
    })
    expect(pushSpy).toHaveBeenCalledTimes(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(pushSpy).toHaveBeenCalledTimes(2)
    expect(result.current.status).toBe('synced')
    expect(result.current.error).toBeNull()
    expect(result.current.dirty).toBe(false)
  })

  it('pushes local edits after the debounce', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    const pushSpy = vi
      .spyOn(syncApi, 'pushCabinet')
      .mockResolvedValue({ doc: docWith('x'), etag: '"r1"' })

    const { result } = renderHook(() => useIt())
    await act(async () => {})

    act(() => result.current.addSlot())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })

    expect(pushSpy).toHaveBeenCalledTimes(1)
    expect(pushSpy.mock.calls[0][2]).toBe('"r0"')
    expect(result.current.dirty).toBe(false)
  })

  it('pushes a waiting edit at once when the cabinet closes', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    const putSpy = vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    const pushSpy = vi
      .spyOn(syncApi, 'pushCabinet')
      .mockResolvedValue({ doc: docWith('x'), etag: '"r1"' })

    const { result, rerender } = renderHook((props: { enabled: boolean }) => useIt(props), {
      initialProps: { enabled: true },
    })
    await act(async () => {})
    act(() => result.current.addSlot())
    await act(async () => rerender({ enabled: false }))

    expect(pushSpy).toHaveBeenCalledTimes(1)
    expect(pushSpy.mock.calls[0][1].cabinets[0].slots).toHaveLength(1)
    // Saved as synced, so the next opening takes the server's copy again.
    expect(putSpy.mock.lastCall?.[0]).toMatchObject({ revision: 1, dirty: false })

    // Nothing waits any more: closing again sends nothing.
    await act(async () => rerender({ enabled: true }))
    await act(async () => rerender({ enabled: false }))
    expect(pushSpy).toHaveBeenCalledTimes(1)
  })

  it('does not send an edit twice when the cabinet closes while it is being saved', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    let answer!: (saved: syncApi.SyncSnapshot) => void
    const pushSpy = vi
      .spyOn(syncApi, 'pushCabinet')
      .mockImplementation(() => new Promise((resolve) => (answer = resolve)))

    const { result, rerender } = renderHook((props: { enabled: boolean }) => useIt(props), {
      initialProps: { enabled: true },
    })
    await act(async () => {})
    act(() => result.current.addSlot())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })
    await act(async () => rerender({ enabled: false }))
    await act(async () => answer({ doc: docWith('x'), etag: '"r1"' }))

    expect(pushSpy).toHaveBeenCalledTimes(1)
    expect(result.current.dirty).toBe(false)
  })

  it('keeps an edit made during a save when reopened at once and this browser cannot be read', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const read = vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    const server: { doc: CabinetDoc | null; rev: number } = { doc: null, rev: 0 }
    vi.spyOn(syncApi, 'fetchCabinet').mockImplementation(async () => ({ doc: server.doc, etag: `"r${server.rev}"` }))
    let answerFirst!: () => void
    const firstAnswer = new Promise<void>((resolve) => (answerFirst = resolve))
    vi.spyOn(syncApi, 'pushCabinet').mockImplementation(async (_token, doc) => {
      if (server.rev === 0) await firstAnswer
      server.doc = doc
      server.rev++
      return { doc, etag: `"r${server.rev}"` }
    })

    const { result, rerender } = renderHook((props: { enabled: boolean }) => useIt(props), {
      initialProps: { enabled: true },
    })
    await act(async () => {})
    act(() => result.current.addSlot())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })
    act(() => result.current.addSlot())
    read.mockRejectedValue(new Error('closed'))
    await act(async () => rerender({ enabled: false }))
    await act(async () => rerender({ enabled: true }))
    await act(async () => answerFirst())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })

    expect(server.doc?.cabinets[0].slots).toHaveLength(2)
    expect(result.current.cabinet.slots).toHaveLength(2)
  })

  it('rebases and retries when the server has a newer revision', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    const pushSpy = vi
      .spyOn(syncApi, 'pushCabinet')
      .mockRejectedValueOnce(
        new syncApi.SyncConflictError({
          doc: docWith('Server'),
          etag: '"r5"',
        }),
      )
      .mockResolvedValue({ doc: docWith('x'), etag: '"r6"' })

    const { result } = renderHook(() => useIt())
    await act(async () => {})

    act(() => result.current.addSlot())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })

    expect(pushSpy).toHaveBeenCalledTimes(2)
    expect(pushSpy.mock.calls[1][2]).toBe('"r5"')
    // The local edit (a new shelf) survives the rebase.
    expect(result.current.cabinet.slots).toHaveLength(1)
    expect(result.current.status).toBe('synced')
  })

  describe('before the first answer from the server', () => {
    /** A device that has never held this cabinet, with the server still answering. */
    async function newDevice(answer: () => Promise<syncApi.SyncSnapshot>) {
      vi.useFakeTimers()
      vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
      const putSpy = vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
      const fetchSpy = vi.spyOn(syncApi, 'fetchCabinet').mockImplementation(answer)
      const pushSpy = vi.spyOn(syncApi, 'pushCabinet').mockResolvedValue({ doc: null, etag: '"r6"' })
      const { result } = renderHook(() => useIt())
      await act(async () => {})
      return { result, putSpy, fetchSpy, pushSpy }
    }

    it('never pushes or stores the starter cabinet, whatever was edited', async () => {
      const { result, putSpy, pushSpy } = await newDevice(
        () => new Promise((resolve) => setTimeout(() => resolve({ doc: docWith('Real'), etag: '"r5"' }), 3000)),
      )
      expect(result.current.ready).toBe(false)
      expect(result.current.status).toBe('loading')

      act(() => result.current.toggleDisplayed(releases[0]))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2999)
      })
      expect(pushSpy).not.toHaveBeenCalled()
      expect(putSpy).not.toHaveBeenCalled()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS * 2)
      })
      expect(result.current.ready).toBe(true)
      expect(result.current.cabinet.name).toBe('Real')
      expect(pushSpy).not.toHaveBeenCalled()
    })

    it('waits out a busy server instead of pushing', async () => {
      const { result, pushSpy } = await newDevice(() => Promise.reject(new syncApi.SyncError('busy', 429, 60_000)))
      act(() => result.current.addSlot())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
      })
      expect(result.current.ready).toBe(false)
      expect(pushSpy).not.toHaveBeenCalled()
    })

    it('reads the server again on retry, rather than pushing', async () => {
      const { result, fetchSpy, pushSpy } = await newDevice(() => Promise.reject(new syncApi.SyncError('refused', 401)))
      expect(result.current.status).toBe('error')

      fetchSpy.mockResolvedValue({ doc: docWith('Real'), etag: '"r5"' })
      await act(async () => result.current.retry())

      expect(result.current.cabinet.name).toBe('Real')
      expect(result.current.error).toBeNull()
      expect(pushSpy).not.toHaveBeenCalled()
    })

    it('uses the server copy when this browser cannot read its own, without writing over that', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.spyOn(store, 'getCabinet').mockRejectedValue(new Error('storage is broken'))
      const putSpy = vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
      vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: docWith('Real'), etag: '"r5"' })
      const { result } = renderHook(() => useIt())
      await waitFor(() => expect(result.current.cabinet.name).toBe('Real'))
      expect(result.current.ready).toBe(true)
      // It may hold edits that never reached the server.
      expect(putSpy).not.toHaveBeenCalled()
    })

    it('shows a stored copy but takes no edits yet: another device may have saved a newer one', async () => {
      vi.useFakeTimers()
      vi.spyOn(store, 'getCabinet').mockResolvedValue({ username: 'alice', doc: docWith('Mine'), revision: 5, dirty: false })
      vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
      vi.spyOn(syncApi, 'fetchCabinet').mockReturnValue(
        new Promise((resolve) => setTimeout(() => resolve({ doc: docWith('Newer'), etag: '"r20"' }), 3000)),
      )
      const pushSpy = vi.spyOn(syncApi, 'pushCabinet').mockResolvedValue({ doc: null, etag: '"r21"' })
      const { result } = renderHook(() => useIt())
      await act(async () => {})
      expect(result.current.cabinet.name).toBe('Mine')
      expect(result.current.ready).toBe(false)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000)
      })
      expect(result.current.cabinet.name).toBe('Newer')
      expect(result.current.ready).toBe(true)
      expect(pushSpy).not.toHaveBeenCalled()
    })

    it('takes edits to a stored copy when the server cannot be reached', async () => {
      vi.spyOn(store, 'getCabinet').mockResolvedValue({ username: 'alice', doc: docWith('Mine'), revision: 5, dirty: false })
      vi.spyOn(syncApi, 'fetchCabinet').mockRejectedValue(new syncApi.SyncError('offline', 0))
      const { result } = renderHook(() => useIt())
      await waitFor(() => expect(result.current.status).toBe('offline'))
      expect(result.current.ready).toBe(true)
    })

    it('is not ready on reopening when this browser stored nothing', async () => {
      vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
      vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
      vi.spyOn(syncApi, 'fetchCabinet')
        .mockResolvedValueOnce({ doc: docWith('Real'), etag: '"r5"' })
        .mockReturnValue(new Promise(() => {}))
      const { result, rerender } = renderHook((enabled: boolean) => useIt({ enabled }), { initialProps: true })
      await waitFor(() => expect(result.current.ready).toBe(true))

      rerender(false)
      rerender(true)
      await waitFor(() => expect(result.current.cabinet.name).toBe('Record Cabinet'))
      expect(result.current.ready).toBe(false)
    })

    it('is not ready for another account until that one is loaded', async () => {
      vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
      vi.spyOn(store, 'getCabinet').mockImplementation(async (username) =>
        username === 'alice' ? { username, doc: docWith('Mine'), revision: 5, dirty: false } : null,
      )
      vi.spyOn(syncApi, 'fetchCabinet')
        .mockResolvedValueOnce({ doc: docWith('Mine'), etag: '"r5"' })
        .mockReturnValue(new Promise(() => {}))
      const { result, rerender } = renderHook((username: string) => useIt({ username }), { initialProps: 'alice' })
      await waitFor(() => expect(result.current.ready).toBe(true))
      rerender('bob')
      expect(result.current.ready).toBe(false)
    })
  })

  it('keeps an edit made while the server is read again after being offline', async () => {
    vi.useFakeTimers()
    const stored = docWith('Mine')
    vi.spyOn(store, 'getCabinet').mockResolvedValue({ username: 'alice', doc: stored, revision: 5, dirty: false })
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet')
      .mockRejectedValueOnce(new syncApi.SyncError('offline', 0))
      .mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ doc: stored, etag: '"r5"' }), 500)))
    const pushSpy = vi.spyOn(syncApi, 'pushCabinet').mockResolvedValue({ doc: stored, etag: '"r6"' })

    const { result } = renderHook(() => useIt())
    await act(async () => {})
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_RETRY_MS)
    })
    act(() => result.current.toggleDisplayed(releases[0]))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(result.current.displayed).toEqual([releases[0]])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })
    expect(pushSpy).toHaveBeenCalledTimes(1)
    expect(pushSpy.mock.calls[0][1].displayed).toEqual([releases[0].instanceId])
    expect(result.current.status).toBe('synced')
  })

  it('keeps the cabinet on screen when a later read finds browser storage broken', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(store, 'getCabinet')
      .mockResolvedValueOnce({ username: 'alice', doc: docWith('Mine'), revision: 5, dirty: false })
      .mockRejectedValue(new Error('storage is broken'))
    vi.spyOn(syncApi, 'fetchCabinet').mockRejectedValue(new syncApi.SyncError('offline', 0))
    const { result } = renderHook(() => useIt())
    await act(async () => {})
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_RETRY_MS)
    })
    expect(syncApi.fetchCabinet).toHaveBeenCalledTimes(2)
    expect(result.current.cabinet.name).toBe('Mine')
  })

  it('keeps an edit made while a later read waits for browser storage', async () => {
    vi.useFakeTimers()
    const row = { username: 'alice', doc: docWith('Mine'), revision: 5, dirty: false }
    vi.spyOn(store, 'getCabinet')
      .mockResolvedValueOnce(row)
      .mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(row), 100)))
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet')
      .mockRejectedValueOnce(new syncApi.SyncError('offline', 0))
      .mockResolvedValue({ doc: docWith('Mine'), etag: '"r5"' })
    const pushSpy = vi.spyOn(syncApi, 'pushCabinet').mockResolvedValue({ doc: null, etag: '"r6"' })
    const { result } = renderHook(() => useIt())
    // The re-read starts, and the edit lands before it is done.
    await act(async () => {})
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_RETRY_MS)
    })
    act(() => result.current.toggleDisplayed(releases[0]))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100 + PUSH_DEBOUNCE_MS)
    })
    expect(result.current.displayed).toEqual([releases[0]])
    expect(pushSpy.mock.lastCall?.[1].displayed).toEqual([releases[0].instanceId])
  })

  it('never uploads the untouched starter cabinet, also when a planned re-read is left over', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    const fetchSpy = vi
      .spyOn(syncApi, 'fetchCabinet')
      .mockRejectedValueOnce(new syncApi.SyncError('offline', 0))
      .mockResolvedValue({ doc: null, etag: '"r0"' })
    const pushSpy = vi.spyOn(syncApi, 'pushCabinet').mockResolvedValue({ doc: null, etag: '"r1"' })
    const { result, rerender } = renderHook((enabled: boolean) => useIt({ enabled }), { initialProps: true })
    await act(async () => {})
    // Closed and opened again before the re-read is due.
    rerender(false)
    rerender(true)
    await act(async () => {})
    expect(result.current.ready).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_RETRY_MS * 2)
    })
    expect(pushSpy).not.toHaveBeenCalled()
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('tries once more when browser storage fails to answer', async () => {
    const mine = docWith('Unsynced')
    vi.spyOn(store, 'getCabinet')
      .mockRejectedValueOnce(new Error('storage hiccup'))
      .mockResolvedValue({ username: 'alice', doc: mine, revision: 5, dirty: true })
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: docWith('Older'), etag: '"r5"' })
    vi.spyOn(syncApi, 'pushCabinet').mockResolvedValue({ doc: mine, etag: '"r6"' })
    const { result } = renderHook(() => useIt())
    await waitFor(() => expect(result.current.status).toBe('synced'))
    expect(result.current.cabinet.name).toBe('Unsynced')
  })

  it('does not take a retry for an edit: a new token gets the newer cabinet', async () => {
    vi.spyOn(store, 'getCabinet').mockResolvedValue({ username: 'alice', doc: docWith('Old'), revision: 5, dirty: false })
    const putSpy = vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    const refused = new syncApi.SyncError('refused', 401)
    vi.spyOn(syncApi, 'fetchCabinet').mockImplementation(async (token) => {
      if (token === 'revoked') throw refused
      return { doc: docWith('Newer'), etag: '"r9"' }
    })
    const pushSpy = vi.spyOn(syncApi, 'pushCabinet').mockRejectedValue(refused)
    const { result, rerender } = renderHook((token: string) => useIt({ token }), { initialProps: 'revoked' })
    await waitFor(() => expect(result.current.status).toBe('error'))
    act(() => result.current.retry())
    await waitFor(() => expect(syncApi.fetchCabinet).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.status).toBe('error'))

    rerender('new')
    await waitFor(() => expect(result.current.cabinet.name).toBe('Newer'))
    expect(pushSpy).not.toHaveBeenCalled()
    expect(putSpy).not.toHaveBeenCalledWith(expect.objectContaining({ dirty: true }))
  })

  it("never saves one account's cabinet as another's when switching during a save", async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockImplementation(async (username) =>
      username === 'alice' ? { username, doc: docWith('Hers'), revision: 5, dirty: false } : null,
    )
    const putSpy = vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockImplementation(async (token) => {
      if (token === 'alice') return { doc: docWith('Hers'), etag: '"r5"' }
      await new Promise((resolve) => setTimeout(resolve, 8000))
      return { doc: docWith('His'), etag: '"r7"' }
    })
    const pushSpy = vi.spyOn(syncApi, 'pushCabinet').mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5000))
      return { doc: null, etag: '"r6"' }
    })
    const { result, rerender } = renderHook((account: string) => useIt({ username: account, token: account }), {
      initialProps: 'alice',
    })
    await act(async () => {})
    // Two edits: the second waits behind a slow save.
    for (let edit = 0; edit < 2; edit++) {
      act(() => void result.current.addSlot(10))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
      })
    }
    rerender('bob')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    expect(pushSpy.mock.calls.map(([token]) => token)).toEqual(['alice'])
    expect(result.current.cabinet.name).toBe('His')
    // Hers keep both edits on this device, still to be synced.
    const hers = putSpy.mock.calls.map(([row]) => row).filter((row) => row.username === 'alice').at(-1)
    expect(hers).toMatchObject({ dirty: true, doc: { cabinets: [{ name: 'Hers', slots: { length: 3 } }] } })
  })

  it("stores another account's edit under that account while the old save is still running", async () => {
    vi.useFakeTimers()
    const rows: Record<string, store.CabinetRow> = {
      alice: { username: 'alice', doc: docWith('Hers'), revision: 5, dirty: false },
      bob: { username: 'bob', doc: docWith('His'), revision: 7, dirty: false },
    }
    vi.spyOn(store, 'getCabinet').mockImplementation(async (username) => rows[username])
    vi.spyOn(store, 'putCabinet').mockImplementation(async (row) => {
      rows[row.username] = row
    })
    vi.spyOn(syncApi, 'fetchCabinet').mockImplementation(async (token) =>
      token === 'alice' ? { doc: docWith('Hers'), etag: '"r5"' } : { doc: docWith('His'), etag: '"r7"' },
    )
    const pushSpy = vi.spyOn(syncApi, 'pushCabinet').mockImplementation(async (token) => {
      await new Promise((resolve) => setTimeout(resolve, 5000))
      return { doc: null, etag: token === 'alice' ? '"r6"' : '"r8"' }
    })
    const { result, rerender } = renderHook((account: string) => useIt({ username: account, token: account }), {
      initialProps: 'alice',
    })
    const editAndPush = async () => {
      await act(async () => {})
      act(() => void result.current.addSlot(10))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
      })
    }
    await editAndPush()
    rerender('bob')
    await editAndPush()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    expect(pushSpy.mock.calls.map(([token]) => token)).toEqual(['alice', 'bob'])
    expect(rows.alice.doc.cabinets[0].name).toBe('Hers')
    expect(rows.bob).toMatchObject({ dirty: false, revision: 8, doc: { cabinets: [{ name: 'His', slots: { length: 2 } }] } })
  })

  it('uploads its copy to an empty server on a retry too', async () => {
    vi.spyOn(store, 'getCabinet').mockResolvedValue({ username: 'alice', doc: docWith('Mine'), revision: 5, dirty: false })
    const putSpy = vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    const pushSpy = vi
      .spyOn(syncApi, 'pushCabinet')
      .mockRejectedValueOnce(new syncApi.SyncError('refused', 401))
      .mockResolvedValue({ doc: null, etag: '"r1"' })
    const { result } = renderHook(() => useIt())
    await waitFor(() => expect(result.current.status).toBe('error'))
    // Not an edit: stored as one, it would win over a newer cabinet later.
    expect(result.current.dirty).toBe(false)
    expect(putSpy).not.toHaveBeenCalled()
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.status).toBe('synced'))
    expect(pushSpy).toHaveBeenCalledTimes(2)
    expect(pushSpy.mock.lastCall?.[1].cabinets[0].name).toBe('Mine')
  })

  it('stores a new edit even when the stored copy could not be read before', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(store, 'getCabinet').mockRejectedValue(new Error('storage hiccup'))
    const putSpy = vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: docWith('Real'), etag: '"r5"' })
    vi.spyOn(syncApi, 'pushCabinet').mockRejectedValue(new syncApi.SyncError('offline', 0))
    const { result } = renderHook(() => useIt())
    await waitFor(() => expect(result.current.ready).toBe(true))
    act(() => result.current.addSlot(30))
    await waitFor(() => expect(putSpy).toHaveBeenCalled())
    expect(putSpy.mock.lastCall?.[0]).toMatchObject({ dirty: true, revision: 5 })
    expect(putSpy.mock.lastCall?.[0].doc.cabinets[0].slots).toHaveLength(2)
  })

  it('uploads its copy to a server that has none, such as one with a fresh data folder', async () => {
    const stored = docWith('Mine')
    vi.spyOn(store, 'getCabinet').mockResolvedValue({ username: 'alice', doc: stored, revision: 5, dirty: false })
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    const pushSpy = vi.spyOn(syncApi, 'pushCabinet').mockResolvedValue({ doc: stored, etag: '"r1"' })

    const { result } = renderHook(() => useIt())
    await waitFor(() => expect(result.current.status).toBe('synced'))

    expect(pushSpy).toHaveBeenCalledTimes(1)
    expect(pushSpy.mock.calls[0][1].cabinets).toEqual(stored.cabinets)
    expect(pushSpy.mock.calls[0][2]).toBe('"r0"')
  })

  it('stays local when there is no token', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    const fetchSpy = vi.spyOn(syncApi, 'fetchCabinet')
    const pushSpy = vi.spyOn(syncApi, 'pushCabinet')

    const { result } = renderHook(() => useIt({ token: null }))
    await act(async () => {})

    act(() => result.current.addSlot())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(pushSpy).not.toHaveBeenCalled()
    expect(result.current.status).toBe('local')
  })

  it('ignores the answer to a push that was in flight when the cabinet was reset', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    const putSpy = vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(store, 'clearCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    let answer: (value: Awaited<ReturnType<typeof syncApi.pushCabinet>>) => void = () => {}
    vi.spyOn(syncApi, 'pushCabinet').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )

    const { result } = renderHook(() => useIt())
    await act(async () => {})
    act(() => result.current.addSlot())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })
    expect(result.current.status).toBe('syncing')

    await act(() => result.current.reset())
    putSpy.mockClear()
    await act(async () => answer({ doc: docWith('x'), etag: '"r1"' }))

    expect(putSpy).not.toHaveBeenCalled()
    expect(result.current.status).toBe('local')
    expect(result.current.cabinet.slots).toHaveLength(0)
  })

  it('removes every shelf, so the layout can start over', async () => {
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })

    const { result } = renderHook(() => useIt())
    await waitFor(() => expect(result.current.status).toBe('synced'))
    addTwoShelves(result)

    act(() => result.current.removeSlot('slot-1'))
    act(() => result.current.removeSlot('slot-2'))
    expect(result.current.cabinet.slots).toHaveLength(0)
    expect(result.current.plan.unplaced).toHaveLength(releases.length)

    act(() => result.current.addSlot())
    expect(result.current.cabinet.slots.map((slot) => slot.id)).toEqual(['slot-1'])
  })

  it('never hands out a shelf id twice after removing one in the middle', async () => {
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })

    const { result } = renderHook(() => useIt())
    await waitFor(() => expect(result.current.status).toBe('synced'))
    addTwoShelves(result)

    act(() => result.current.addSlot())
    act(() => result.current.removeSlot('slot-2'))
    act(() => result.current.addSlot())

    const ids = result.current.cabinet.slots.map((slot) => slot.id)
    expect(ids).toEqual(['slot-1', 'slot-3', 'slot-4'])
    expect(new Set(ids).size).toBe(ids.length)
  })

  describe('gatefolds', () => {
    const synced = async () => {
      vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
      vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
      vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    }

    it('counts a gatefold the release notes found as two spaces', async () => {
      await synced()
      scan.notes = { [String(releases[0].id)]: 'Gatefold sleeve.' }
      const { result } = renderHook(() => useIt())
      await waitFor(() => expect(result.current.status).toBe('synced'))
      addTwoShelves(result)

      const units = result.current.plan.slots.flatMap((slot) => slot.records.map((record) => record.units))
      expect(units.sort()).toEqual([1, 2])
    })

    it('stores a manual call in the synced document, and drops it when it agrees with Discogs again', async () => {
      await synced()
      const { result } = renderHook(() => useIt())
      await waitFor(() => expect(result.current.status).toBe('synced'))
      const id = String(releases[0].id)

      act(() => result.current.toggleGatefold(releases[0]))
      expect(result.current.sleeves.overrides).toEqual({ [id]: true })
      expect(result.current.dirty).toBe(true)

      act(() => result.current.toggleGatefold(releases[0]))
      expect(result.current.sleeves.overrides).toEqual({})
    })

    it('lets the user overrule a gatefold Discogs reports', async () => {
      await synced()
      scan.notes = { [String(releases[0].id)]: 'Gatefold sleeve.' }
      const { result } = renderHook(() => useIt())
      await waitFor(() => expect(result.current.status).toBe('synced'))
      addTwoShelves(result)

      act(() => result.current.toggleGatefold(releases[0]))
      expect(result.current.sleeves.overrides).toEqual({ [String(releases[0].id)]: false })
      const units = result.current.plan.slots.flatMap((slot) => slot.records.map((record) => record.units))
      expect(units).toEqual([1, 1])
    })

    it('restores manual calls from the stored document', async () => {
      const stored = { ...docWith('Record Cabinet'), sleeves: { [String(releases[1].id)]: true } }
      vi.spyOn(store, 'getCabinet').mockResolvedValue({ username: 'alice', doc: stored, revision: 1, dirty: false })
      vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)

      const { result } = renderHook(() => useIt({ token: null }))
      await waitFor(() => expect(result.current.sleeves.overrides).toEqual(stored.sleeves))
    })

    it('holds the release-notes scan until the collection has loaded and there is a shelf', async () => {
      vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
      vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
      const { result, rerender } = renderHook(({ ready }) => useIt({ token: null, collectionReady: ready }), {
        initialProps: { ready: true },
      })
      await waitFor(() => expect(result.current.ready).toBe(true))
      expect(scan.paused.at(-1)).toBe(true)
      addTwoShelves(result)
      expect(scan.paused.at(-1)).toBe(false)
      rerender({ ready: false })
      expect(scan.paused.at(-1)).toBe(true)
    })

    it('toggles a call made before the notes agreed with it back to standard, in one press', async () => {
      // Marked as gatefold, then the notes said so too: the call no longer
      // disagrees, so one press makes it a standard sleeve, as the button shows.
      await synced()
      const id = String(releases[0].id)
      const stored = { ...docWith('Record Cabinet'), sleeves: { [id]: true } }
      vi.spyOn(store, 'getCabinet').mockResolvedValue({ username: 'alice', doc: stored, revision: 1, dirty: false })
      scan.notes = { [id]: 'Gatefold sleeve.' }
      const { result } = renderHook(() => useIt({ token: null }))
      await waitFor(() => expect(result.current.sleeves.overrides).toEqual({ [id]: true }))

      act(() => result.current.toggleGatefold(releases[0]))
      expect(result.current.sleeves.overrides).toEqual({ [id]: false })
    })

    it('keeps a toggle made while a push is in flight', async () => {
      vi.useFakeTimers()
      await synced()
      let release: () => void = () => {}
      const pushSpy = vi
        .spyOn(syncApi, 'pushCabinet')
        .mockImplementationOnce(
          (_token, doc) =>
            new Promise((resolve) => {
              release = () => resolve({ doc, etag: '"r1"' })
            }),
        )
        .mockImplementation(async (_token, doc) => ({ doc, etag: '"r2"' }))
      const { result } = renderHook(() => useIt())
      await act(async () => {})

      act(() => result.current.addSlot())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
      })
      act(() => result.current.toggleGatefold(releases[0]))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
        release()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
      })

      expect(pushSpy).toHaveBeenCalledTimes(2)
      expect(pushSpy.mock.calls[1][1].sleeves).toEqual({ [String(releases[0].id)]: true })
      expect(result.current.dirty).toBe(false)
    })

    it('keeps the manual calls through a sync conflict', () => {
      const local = { ...docWith('Record Cabinet'), sleeves: { '7': true } }
      expect(rebaseCabinetDoc(local).sleeves).toEqual({ '7': true })
    })
  })

  it('keeps an edit made while a push is in flight, and pushes it next', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    const putSpy = vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    let release: () => void = () => {}
    const pushSpy = vi
      .spyOn(syncApi, 'pushCabinet')
      .mockImplementationOnce(
        (_token, doc) =>
          new Promise((resolve) => {
            release = () => resolve({ doc, etag: '"r1"' })
          }),
      )
      .mockImplementation(async (_token, doc) => ({ doc, etag: '"r2"' }))

    const { result } = renderHook(() => useIt())
    await act(async () => {})
    addTwoShelves(result)

    // Remove shelf 2; its push goes out and hangs.
    act(() => {
      result.current.removeSlot('slot-2')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })
    expect(pushSpy).toHaveBeenCalledTimes(1)

    // Remove shelf 1 while that push is in flight, then let it land.
    act(() => {
      result.current.removeSlot('slot-1')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
      release()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS)
    })

    // The second removal survives and reaches the server, one push at a time,
    // from the revision the first push saved.
    expect(result.current.cabinet.slots).toEqual([])
    expect(pushSpy).toHaveBeenCalledTimes(2)
    expect(pushSpy.mock.calls[1][1].cabinets[0].slots).toEqual([])
    expect(pushSpy.mock.calls[1][2]).toBe('"r1"')
    expect(result.current.dirty).toBe(false)
    // The newest copy stored locally is the empty cabinet.
    expect(putSpy.mock.calls.at(-1)?.[0].doc.cabinets[0].slots).toEqual([])
  })

  it('keeps a started-over cabinet empty when it loads again', async () => {
    const empty = { ...docWith('Record Cabinet'), cabinets: [{ id: 'main', name: 'Record Cabinet', slots: [] }] }
    vi.spyOn(store, 'getCabinet').mockResolvedValue({ username: 'alice', doc: empty, revision: 2, dirty: false })
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: empty, etag: '"r2"' })

    const { result } = renderHook(() => useIt())
    await waitFor(() => expect(result.current.status).toBe('synced'))
    expect(result.current.cabinet.slots).toEqual([])
    expect(result.current.plan.unplaced).toHaveLength(releases.length)
  })

  it('keeps a cabinet another device started over empty', async () => {
    const empty = { ...docWith('Record Cabinet'), cabinets: [{ id: 'main', name: 'Record Cabinet', slots: [] }] }
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: empty, etag: '"r7"' })

    const { result } = renderHook(() => useIt())
    await waitFor(() => expect(result.current.status).toBe('synced'))
    expect(result.current.cabinet.slots).toEqual([])
  })

  it('puts a removed shelf back where it was', async () => {
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    const { result } = renderHook(() => useIt())
    await waitFor(() => expect(result.current.status).toBe('synced'))
    addTwoShelves(result)

    act(() => result.current.updateSlot('slot-1', { capacity: 30 }))
    let removed: ReturnType<typeof result.current.removeSlot> = null
    act(() => {
      removed = result.current.removeSlot('slot-1')
    })
    expect(removed).toEqual({ slot: { id: 'slot-1', label: 'Shelf 1', capacity: 30 }, index: 0 })
    expect(result.current.cabinet.slots.map((slot) => slot.id)).toEqual(['slot-2'])

    act(() => result.current.restoreSlot(removed!))
    expect(result.current.cabinet.slots).toEqual([
      { id: 'slot-1', label: 'Shelf 1', capacity: 30 },
      { id: 'slot-2', label: 'Shelf 2', capacity: 75 },
    ])
  })

  it('gives a restored shelf a fresh id when a new shelf took its old one', async () => {
    vi.spyOn(store, 'getCabinet').mockResolvedValue(null)
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)
    vi.spyOn(syncApi, 'fetchCabinet').mockResolvedValue({ doc: null, etag: '"r0"' })
    const { result } = renderHook(() => useIt())
    await waitFor(() => expect(result.current.status).toBe('synced'))
    addTwoShelves(result)

    let removed: ReturnType<typeof result.current.removeSlot> = null
    act(() => {
      removed = result.current.removeSlot('slot-2')
    })
    act(() => result.current.addSlot())
    act(() => result.current.restoreSlot(removed!))
    const ids = result.current.cabinet.slots.map((slot) => slot.id)
    expect(new Set(ids).size).toBe(3)
  })

  it('repairs shelves that share an id when the cabinet loads', async () => {
    const doubled = {
      ...docWith('Record Cabinet'),
      cabinets: [
        {
          id: 'main',
          name: 'Record Cabinet',
          slots: [
            { id: 'slot-1', label: 'Shelf 1', capacity: 10 },
            { id: 'slot-2', label: 'Shelf 2', capacity: 20 },
            { id: 'slot-2', label: 'Shelf 3', capacity: 30 },
          ],
        },
      ],
    }
    vi.spyOn(store, 'getCabinet').mockResolvedValue({ username: 'alice', doc: doubled, revision: 1, dirty: false })
    vi.spyOn(store, 'putCabinet').mockResolvedValue(undefined)

    const { result } = renderHook(() => useIt({ token: null }))
    await waitFor(() => expect(result.current.cabinet.slots).toHaveLength(3))
    expect(result.current.cabinet.slots.map((slot) => [slot.id, slot.capacity])).toEqual([
      ['slot-1', 10],
      ['slot-2', 20],
      ['slot-3', 30],
    ])
  })
})

describe('withUniqueSlotIds', () => {
  it('leaves a cabinet with unique ids untouched', () => {
    const cabinets = [defaultCabinet()]
    expect(withUniqueSlotIds(cabinets)[0]).toBe(cabinets[0])
  })
})

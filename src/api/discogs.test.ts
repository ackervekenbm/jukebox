// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchCollection,
  fetchCollectionValue,
  fetchFolders,
  fetchMasterYears,
  fetchReleaseDetails,
  fetchReleaseNotes,
} from './discogs'
import { discogsBudget } from './rateLimit'
import { json, mockFetch } from '../test/http'

const API = '/discogs'

function collectionPage(page: number, pages: number, items: number): Response {
  return json({
    pagination: { page, pages, per_page: 100, items },
    releases: [{ id: page, instance_id: page }],
  })
}

/** A 200 whose body starts and then ends the way `end` makes it. */
function brokenOff(end: (body: ReadableStreamDefaultController<Uint8Array>) => void): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(body) {
        body.enqueue(new TextEncoder().encode('{"folders": ['))
        end(body)
      },
    }),
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  discogsBudget.reset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('fetchFolders', () => {
  it('hits the folders endpoint with the token', async () => {
    mockFetch(() => json({ folders: [{ id: 1, name: 'All', count: 3 }] }))

    const folders = await fetchFolders('alice', 'tok')

    expect(folders).toEqual([{ id: 1, name: 'All', count: 3 }])
    const [url, init] = vi.mocked(fetch).mock.calls[0]
    expect(String(url)).toBe(`${API}/users/alice/collection/folders`)
    expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Discogs token=tok' })
  })

  it('turns non-OK responses into a DiscogsError with guidance', async () => {
    mockFetch(() => json({ message: 'Invalid token' }, 401))
    await expect(fetchFolders('alice', 'bad')).rejects.toMatchObject({
      status: 401,
      message: expect.stringContaining('Check your personal access token.'),
    })
  })

  it('retries transient network failures with backoff', async () => {
    let calls = 0
    mockFetch(() => {
      if (calls++ === 0) throw new TypeError('network down')
      return json({ folders: [] })
    })

    const promise = fetchFolders('alice', 'tok')
    // first backoff is 1000 * 2^1 + random(0..400)
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toEqual([])
    expect(calls).toBe(2)
  })

  it('gives up with a network error after exhausting retries', async () => {
    mockFetch(() => {
      throw new TypeError('always offline')
    })

    const promise = fetchFolders('alice', 'tok')
    // Attach the assertion before advancing so the rejection is handled in
    // time; otherwise Node flags it as unhandled.
    const assertion = expect(promise).rejects.toMatchObject({ status: 0 })
    await vi.runAllTimersAsync()
    await assertion
  })

  it('rides out a short outage the proxy reports as a 5xx', async () => {
    let calls = 0
    mockFetch(() =>
      ++calls < 3 ? json({ error: 'Discogs API is unreachable' }, 502) : json({ folders: [{ id: 1, name: 'All', count: 3 }] }),
    )
    const promise = fetchFolders('alice', 'tok')
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toHaveLength(1)
    expect(calls).toBe(3)
  })

  it('gives up on a 5xx that lasts, with what the server said', async () => {
    mockFetch(() => json({ error: 'Discogs API is unreachable' }, 502))
    const failed = expect(fetchFolders('alice', 'tok')).rejects.toMatchObject({
      status: 502,
      message: 'Discogs API is unreachable',
    })
    await vi.runAllTimersAsync()
    await failed
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('tries again when an answer breaks off halfway', async () => {
    const answers = [
      () => brokenOff((body) => body.error(new TypeError('connection lost'))),
      () => brokenOff((body) => body.close()),
      () => json({ folders: [{ id: 1, name: 'All', count: 3 }] }),
    ]
    mockFetch(() => answers.shift()?.())

    const promise = fetchFolders('alice', 'tok')
    promise.catch(() => {})
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toEqual([{ id: 1, name: 'All', count: 3 }])
  })

  it('tries again when an answer stalls after its headers', async () => {
    let calls = 0
    mockFetch((_url, init) =>
      calls++ === 0
        ? brokenOff((body) => init?.signal?.addEventListener('abort', () => body.error(new DOMException('', 'AbortError'))))
        : json({ folders: [] }),
    )

    let result: unknown
    void fetchFolders('alice', 'tok').then((folders) => (result = folders))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(result).toEqual([])
    expect(calls).toBe(2)
  })

  it('lets a slow answer finish as long as it keeps coming', async () => {
    const parts = ['{"folders"', ': [', ']', '}']
    mockFetch((_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        async pull(stream) {
          await new Promise((resolve) => setTimeout(resolve, 15_000))
          if (init?.signal?.aborted) return stream.error(new DOMException('', 'AbortError'))
          stream.enqueue(new TextEncoder().encode(parts.shift()))
          if (parts.length === 0) stream.close()
        },
      })
      return new Response(body)
    })

    const promise = fetchFolders('alice', 'tok')
    promise.catch(() => {})
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toEqual([])
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('recovers from a 429 using Retry-After', async () => {
    let calls = 0
    mockFetch(() => {
      if (calls++ === 0) return json({ message: 'rate limited' }, 429, { 'Retry-After': '1' })
      return json({ folders: [] })
    })

    const promise = fetchFolders('alice', 'tok')
    // The budget holds the retry for the Retry-After second, then until the
    // two requests a user-facing call keeps in reserve have come back (~2 s).
    await vi.advanceTimersByTimeAsync(1_999)
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await expect(promise).resolves.toEqual([])
    expect(calls).toBe(2)
  })
})

describe('fetchCollection', () => {
  it('pages through the collection and reports progress', async () => {
    let page = 0
    mockFetch(() => {
      page++
      return collectionPage(page, 2, 2)
    })
    const onProgress = vi.fn()

    const promise = fetchCollection('alice', 'tok', onProgress)
    // 1100ms pacing between pages
    await vi.runAllTimersAsync()

    const result = await promise
    expect(result.items).toBe(2)
    expect(result.releases.map((r) => r.instance_id)).toEqual([1, 2])

    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url))
    expect(urls).toHaveLength(2)
    expect(urls[0]).toContain('page=1&per_page=100')
    expect(urls[1]).toContain('page=2&per_page=100')
    expect(onProgress.mock.calls).toEqual([
      [{ loaded: 1, total: 2 }],
      [{ loaded: 2, total: 2 }],
    ])
  })

  it('aborts cleanly when the caller signal is cancelled', async () => {
    const controller = new AbortController()
    mockFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = (init as RequestInit).signal
          if (signal?.aborted) reject(new DOMException('Aborted', 'AbortError'))
          else signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        }),
    )

    const promise = fetchCollection('alice', 'tok', undefined, controller.signal)
    controller.abort()

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('fetchMasterYears', () => {
  it('resolves years, caches nulls for 404s, and streams via callbacks', async () => {
    mockFetch((url) => {
      const match = /\/masters\/(\d+)$/.exec(url)
      const id = match ? Number(match[1]) : 0
      if (id === 3) return json({ message: 'Not found' }, 404)
      return json({ id, year: 1975 + id })
    })
    const onMasterYear = vi.fn()
    const onProgress = vi.fn()

    const promise = fetchMasterYears([1, 2, 3, 4], 'tok', onProgress, undefined, onMasterYear)
    await vi.runAllTimersAsync()

    const result = await promise
    expect(result).toEqual({ 1: 1976, 2: 1977, 3: null, 4: 1979 })
    expect(onProgress).toHaveBeenLastCalledWith(4, 4)
    expect(onMasterYear.mock.calls.map(([id]) => id)).toEqual([1, 2, 3, 4])
  })

  it('backs off on 429s and still caches the year', async () => {
    let calls = 0
    mockFetch(() => {
      if (calls++ === 0) return json({ message: 'throttled' }, 429, { 'Retry-After': '1' })
      return json({ id: 1, year: 1980 })
    })

    const promise = fetchMasterYears([1], 'tok')
    // Past the Retry-After second, a background lookup also waits for its
    // larger reserve (10) to come back before trying again (~10 s).
    await vi.advanceTimersByTimeAsync(9_999)
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await expect(promise).resolves.toEqual({ 1: 1980 })
    expect(calls).toBe(2)
  })

  it('asks again for a year whose answer breaks off halfway', async () => {
    let calls = 0
    mockFetch(() =>
      calls++ === 0 ? brokenOff((body) => body.error(new TypeError('connection lost'))) : json({ id: 1, year: 1971 }),
    )

    const promise = fetchMasterYears([1], 'tok')
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toEqual({ 1: 1971 })
  })

  it('drops masters that stay rate-limited (not cached for retry)', async () => {
    mockFetch(() => json({ message: 'throttled' }, 429, { 'Retry-After': '1' }))

    const promise = fetchMasterYears([1], 'tok')
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toEqual({})
  })

  it('fetches every master, a handful at a time', async () => {
    let page = 0
    mockFetch(() => {
      page++
      return json({ id: page, year: 1900 + page })
    })

    const promise = fetchMasterYears([10, 20, 30, 40, 50, 60, 70], 'tok')
    await vi.runAllTimersAsync()

    const result = await promise
    expect(Object.keys(result)).toHaveLength(7)
  })
})

describe('fetchReleaseDetails', () => {
  it('returns the tracklist and the notes', async () => {
    const notes = '180 Gram Heavyweight Vinyl\nGatefold sleeve.\nMade in the EU.'
    mockFetch(() =>
      json({ id: 5, title: 'X', year: 2000, tracklist: [{ position: 'A1', title: 'T', duration: '1:00' }], notes }),
    )
    await expect(fetchReleaseDetails(5, 'tok')).resolves.toEqual({
      tracks: [{ position: 'A1', title: 'T', duration: '1:00' }],
      notes,
    })
  })

  it('reads a release without notes as empty notes', async () => {
    mockFetch(() => json({ id: 5, title: 'X', year: 2000, tracklist: [] }))
    await expect(fetchReleaseDetails(5, 'tok')).resolves.toEqual({ tracks: [], notes: '' })
  })

  it('keeps no more than a few thousand characters of notes', async () => {
    mockFetch(() => json({ id: 5, title: 'X', year: 2000, tracklist: [], notes: 'x'.repeat(10_000) }))
    const { notes } = await fetchReleaseDetails(5, 'tok')
    expect(notes).toHaveLength(4000)
  })
})

describe('fetchReleaseNotes', () => {
  it('reads each release once, streams its notes, and gives a removed release none', async () => {
    const requested: string[] = []
    mockFetch((url) => {
      requested.push(url)
      const id = Number(/\/releases\/(\d+)$/.exec(url)?.[1])
      if (id === 3) return json({ message: 'Release not found.' }, 404)
      return json({ id, title: 'X', year: 2000, tracklist: [], notes: id === 1 ? 'Gate-fold cover' : undefined })
    })
    const onRelease = vi.fn()

    const promise = fetchReleaseNotes([1, 2, 3, 1], 'tok', undefined, undefined, onRelease)
    await vi.runAllTimersAsync()

    await expect(promise).resolves.toEqual({ 1: 'Gate-fold cover', 2: '', 3: '' })
    expect(requested).toEqual([`${API}/releases/1`, `${API}/releases/2`, `${API}/releases/3`])
    expect(onRelease.mock.calls).toEqual([
      [1, 'Gate-fold cover'],
      [2, ''],
      [3, ''],
    ])
  })

  it('leaves a release that keeps failing out, so it is asked again later', async () => {
    mockFetch(() => json({ message: 'boom' }, 500))

    const promise = fetchReleaseNotes([1], 'tok')
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toEqual({})
  })

  it('skips a release whose answer is not JSON, and keeps going', async () => {
    mockFetch((url) =>
      url.endsWith('/releases/1')
        ? new Response('<html>maintenance</html>', { status: 200 })
        : json({ id: 2, title: 'X', year: 2000, tracklist: [], notes: 'Gatefold' }),
    )

    const promise = fetchReleaseNotes([1, 2], 'tok')
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toEqual({ 2: 'Gatefold' })
  })

  it('keeps counting while one lookup is slow, instead of waiting for it', async () => {
    let finishSlow: () => void = () => {}
    mockFetch((url) => {
      const id = Number(/\/releases\/(\d+)$/.exec(url)?.[1])
      const body = json({ id, title: 'X', year: 2000, tracklist: [], notes: `notes ${id}` })
      if (id !== 1) return body
      return new Promise<Response>((resolve) => {
        finishSlow = () => resolve(body)
      })
    })
    const onProgress = vi.fn()
    const onRelease = vi.fn()

    const promise = fetchReleaseNotes([1, 2, 3, 4], 'tok', onProgress, undefined, onRelease)
    await vi.advanceTimersByTimeAsync(5_000)

    // Release 1 is still out; the other three are counted and handed on.
    expect(onRelease.mock.calls.map(([id]) => id)).toEqual([2, 3, 4])
    expect(onProgress.mock.calls).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
    ])

    finishSlow()
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toEqual({ 1: 'notes 1', 2: 'notes 2', 3: 'notes 3', 4: 'notes 4' })
    expect(onProgress).toHaveBeenLastCalledWith(4, 4)
  })

  it('keeps at most six lookups in flight, started at a steady pace', async () => {
    const starts: number[] = []
    mockFetch(() => {
      starts.push(Date.now())
      return new Promise<Response>(() => {})
    })

    void fetchReleaseNotes([1, 2, 3, 4, 5, 6, 7, 8, 9], 'tok')
    await vi.advanceTimersByTimeAsync(15_000)

    expect(starts).toHaveLength(6)
    const gaps = starts.slice(1).map((start, index) => start - starts[index])
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(1_180)
  })

  it('stops at once when Discogs refuses the token, instead of failing every release', async () => {
    let calls = 0
    mockFetch(() => {
      calls++
      return json({ message: 'You must authenticate to access this resource.' }, 401)
    })

    const promise = fetchReleaseNotes([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'bad')
    const outcome = expect(promise).rejects.toMatchObject({ name: 'DiscogsError', status: 401 })
    await vi.runAllTimersAsync()
    await outcome
    // The first refusal stops the run: no other lookup starts.
    expect(calls).toBe(1)
  })

  it('cancels lookups still waiting when one is refused, so the error comes at once', async () => {
    let calls = 0
    mockFetch((url) => {
      calls++
      // Release 1 is slow and then refused; the others are throttled for 30 s.
      if (url.endsWith('/releases/1')) {
        return new Promise<Response>((resolve) =>
          setTimeout(() => resolve(json({ message: 'You must authenticate.' }, 401)), 3_000),
        )
      }
      return json({ message: 'throttled' }, 429, { 'Retry-After': '30' })
    })

    const promise = fetchReleaseNotes([1, 2, 3], 'bad')
    const outcome = expect(promise).rejects.toMatchObject({ name: 'DiscogsError', status: 401 })
    // Three seconds in, the refusal arrives while 2 waits to retry and 3 waits
    // to start, both behind release 2's 30 s pause. Neither waits it out.
    await vi.advanceTimersByTimeAsync(3_000)
    await outcome
    expect(calls).toBe(2)
  })

  it('stops at once when the caller gives up', async () => {
    const controller = new AbortController()
    mockFetch(() => json({ message: 'throttled' }, 429, { 'Retry-After': '30' }))

    const promise = fetchReleaseNotes([1, 2, 3], 'tok', undefined, controller.signal)
    const outcome = expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(100)
    controller.abort()
    await vi.advanceTimersByTimeAsync(0)
    await outcome
  })

  it('ends the run when a result callback throws, instead of losing the error', async () => {
    mockFetch((url) => {
      const id = Number(/\/releases\/(\d+)$/.exec(url)?.[1])
      return json({ id, title: 'X', year: 2000, tracklist: [], notes: '' })
    })
    const promise = fetchReleaseNotes([1, 2], 'tok', undefined, undefined, () => {
      throw new Error('broken listener')
    })
    const outcome = expect(promise).rejects.toThrow('broken listener')
    await vi.runAllTimersAsync()
    await outcome
  })
})

describe('fetchCollectionValue', () => {
  it('asks the collection value endpoint with the owner token', async () => {
    mockFetch(() =>
      json({ minimum: '$1,737.04', median: '$5,234.56', maximum: '$9,999.99' }),
    )

    const value = await fetchCollectionValue('alice', 'tok')

    expect(value).toEqual({
      minimum: '$1,737.04',
      median: '$5,234.56',
      maximum: '$9,999.99',
    })
    const [url, init] = vi.mocked(fetch).mock.calls[0]
    expect(String(url)).toBe(`${API}/users/alice/collection/value`)
    expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Discogs token=tok' })
  })

  it('normalizes plain numbers and missing figures to display strings', async () => {
    mockFetch(() => json({ minimum: 120.5 }))

    const value = await fetchCollectionValue('alice', 'tok')

    expect(value).toEqual({ minimum: '120.5', median: '', maximum: '' })
  })

  it('url-encodes the username', async () => {
    mockFetch(() => json({ minimum: '$0' }))

    await fetchCollectionValue('a b/c', 'tok')

    expect(String(vi.mocked(fetch).mock.calls[0][0])).toBe(
      `${API}/users/a%20b%2Fc/collection/value`,
    )
  })

  it('surfaces a DiscogsError when the token is not the collection owner', async () => {
    mockFetch(() => json({ message: 'You are not the owner of this collection' }, 403))
    await expect(fetchCollectionValue('alice', 'other-tok')).rejects.toMatchObject({ status: 403 })
  })

  it('recovers from a 429 using Retry-After', async () => {
    let calls = 0
    mockFetch(() => {
      if (calls++ === 0) return json({ message: 'rate limited' }, 429, { 'Retry-After': '1' })
      return json({ minimum: '$1', median: '$2', maximum: '$3' })
    })

    const promise = fetchCollectionValue('alice', 'tok')
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toMatchObject({ median: '$2' })
    expect(calls).toBe(2)
  })
})

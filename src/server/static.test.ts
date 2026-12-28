// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment node

import { afterAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import request from 'supertest'

const root = mkdtempSync(path.join(tmpdir(), 'jukebox-static-'))
// Under a dot folder, like an install in ~/.local.
const dist = path.join(root, '.local', 'dist')
for (const file of ['index.html', 'sw.js', 'icons/icon-192.png', 'assets/index-abc123.js']) {
  mkdirSync(path.dirname(path.join(dist, file)), { recursive: true })
  writeFileSync(path.join(dist, file), file)
}
process.env.CLIENT_DIST = dist
process.env.DATA_DIR = path.join(root, 'data')

const { createApp } = await import('./app')
const { closeDb } = await import('./db')
const app = createApp()

afterAll(() => {
  closeDb()
  rmSync(root, { recursive: true, force: true })
})

describe('static files', () => {
  it('refuses to be shown inside another page', async () => {
    const res = await request(app).get('/index.html')
    expect(res.headers['content-security-policy']).toBe("frame-ancestors 'none'")
  })

  it('answers any other path with the app, also when installed under a dot folder', async () => {
    const res = await request(app).get('/some/page').expect(200)
    expect(res.text).toBe('index.html')
  })

  const cacheControl = async (url: string) => (await request(app).get(url).expect(200)).headers['cache-control']

  it('caches build files for good, as their names change with their content', async () => {
    expect(await cacheControl('/assets/index-abc123.js')).toBe('public, max-age=31536000, immutable')
  })

  it('checks everything with a fixed name again, icons included', async () => {
    expect(await cacheControl('/index.html')).toBe('no-cache')
    expect(await cacheControl('/sw.js')).toBe('no-cache')
    expect(await cacheControl('/icons/icon-192.png')).toBe('public, max-age=0')
  })
})

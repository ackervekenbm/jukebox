// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment node

import { afterEach, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

it('fails loudly when its port is taken, so a service manager restarts it', async () => {
  const other = createServer()
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => other.close())
  const dataDir = await mkdtemp(path.join(tmpdir(), 'jukebox-listen-'))
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }))

  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String((other.address() as AddressInfo).port), DATA_DIR: dataDir },
  })
  let output = ''
  child.stdout.on('data', (chunk) => (output += chunk))
  child.stderr.on('data', (chunk) => (output += chunk))
  const code = await new Promise((resolve) => child.on('exit', resolve))

  expect(code).not.toBe(0)
  expect(output).toContain('EADDRINUSE')
  expect(output).not.toContain('(client + API)')
}, 20_000)

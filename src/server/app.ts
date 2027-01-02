// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

import express, { type ErrorRequestHandler, type Request, type Response } from 'express'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { cabinetDocSchema, type CabinetDoc } from '../shared/cabinetDoc'
import { etagForRevision, parseEtag } from '../shared/etag'
import { AuthError, parseToken, resolveUsername } from './auth'
import { dbReady, getCabinetRow, putCabinetRow, ConflictError } from './db'
import { CLIENT_DIST as distDir } from './config'
import { discogsProxy } from './discogsProxy'

/**
 * Largest JSON body the API takes, in bytes. A bigger one gets a JSON 413,
 * which the client shows as "too large to sync".
 */
export const SYNC_BODY_LIMIT_BYTES = 256 * 1024


const NO_CACHE_FILES = ['index.html', 'sw.js', 'manifest.webmanifest']

async function requireUser(req: Request, res: Response): Promise<string | null> {
  try {
    const token = parseToken(req.headers.authorization)
    if (!token) throw new AuthError(401, 'Missing Discogs token')
    return await resolveUsername(token)
  } catch (err) {
    const status = err instanceof AuthError ? err.status : 500
    if (status >= 500 || status === 429) console.error('[auth] identity check failed', err)
    if (err instanceof AuthError && err.retryAfter) res.set('Retry-After', err.retryAfter)
    res.status(status).json({ error: 'Discogs authentication failed' })
    return null
  }
}

export function createApp(): express.Express {
  const app = express()
  app.disable('x-powered-by')
  // Your Discogs token is in the browser: a page that frames it could steer your clicks into it (clickjacking).
  app.use((_req, res, next) => {
    res.set('Content-Security-Policy', "frame-ancestors 'none'")
    next()
  })
  app.use(express.json({ limit: SYNC_BODY_LIMIT_BYTES }))

  app.get('/api/health', (_req, res) => {
    const db = dbReady()
    res.status(db ? 200 : 500).json({ ok: db, db })
  })

  app.get('/api/sync/cabinet', async (req, res) => {
    const username = await requireUser(req, res)
    if (!username) return
    const row = getCabinetRow(username)
    res.json({
      username,
      doc: row ? (JSON.parse(row.doc) as unknown) : null,
      etag: etagForRevision(row?.revision ?? 0),
    })
  })

  app.put('/api/sync/cabinet', async (req, res) => {
    const username = await requireUser(req, res)
    if (!username) return

    const parsed = cabinetDocSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid cabinet document', issues: parsed.error.issues })
      return
    }

    const ifMatch = req.headers['if-match']
    if (!ifMatch) {
      res.status(428).json({ error: 'If-Match header is required' })
      return
    }
    const expected = parseEtag(ifMatch)
    if (expected === null) {
      res.status(400).json({ error: 'Malformed If-Match header' })
      return
    }

    try {
      // An app version from before sleeve calls, synced options or displayed
      // records existed saves without them; keep the stored ones rather than
      // wiping them. Current clients always send every field.
      let saved: CabinetDoc = parsed.data
      const row = putCabinetRow(
        username,
        (current) => {
          const { sleeves, options, displayed } = parsed.data
          if ((!sleeves || !options || !displayed) && current) {
            const stored = cabinetDocSchema.safeParse(JSON.parse(current.doc))
            if (stored.success) {
              const kept = stored.data
              saved = {
                ...(kept.sleeves && { sleeves: kept.sleeves }),
                ...(kept.options && { options: kept.options }),
                ...(kept.displayed && { displayed: kept.displayed }),
                ...parsed.data,
              }
            }
          }
          return JSON.stringify(saved)
        },
        expected,
      )
      res.json({ username, doc: saved, etag: etagForRevision(row.revision) })
    } catch (err) {
      if (err instanceof ConflictError) {
        const current = err.current
        res.status(409).json({
          error: 'Cabinet document is out of date',
          doc: current ? (JSON.parse(current.doc) as unknown) : null,
          etag: etagForRevision(current?.revision ?? 0),
        })
        return
      }
      throw err
    }
  })

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not Found' })
  })

  app.use('/discogs', discogsProxy)

  if (existsSync(path.join(distDir, 'index.html'))) {
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath)
          if (NO_CACHE_FILES.includes(base)) {
            res.setHeader('Cache-Control', 'no-cache')
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            // Only these carry a content hash in their name.
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
          }
        },
      }),
    )
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next()
        return
      }
      // By name within the folder: Express refuses a full path with a dot folder in it, like ~/.local.
      res.sendFile('index.html', { root: distDir }, (err) => {
        if (err) next(err)
      })
    })
  } else {
    console.info('[jukebox] no client build found; serving API only')
  }

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    const status: number = typeof err?.status === 'number' ? err.status : 500
    if (status >= 500) console.error('[server]', err)
    res.status(status).json({ error: status >= 500 ? 'Internal Server Error' : err.message })
  }
  app.use(errorHandler)

  return app
}

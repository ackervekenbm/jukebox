// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { FormEvent, ReactNode } from 'react'
import type { Settings as SettingsType } from '../db/settings'
import type { ThemeId } from '../theme'
import { THEMES } from '../theme'
import { VinylIcon, CloseIcon } from './icons'

const OWNER = __REPO__.split('/')[0]

interface SettingsProps {
  initial: SettingsType
  theme: ThemeId
  onThemeChange: (theme: ThemeId) => void
  onSave: (settings: SettingsType) => void
  /** Collapse each master's pressings into one stacked card. */
  groupPressings: boolean
  onGroupPressingsChange: (grouped: boolean) => void
  /** How many recent picks the random picker should avoid. */
  pickerSkip: number
  /** Fires on every edit; the caller clamps and persists immediately. */
  onPickerSkipChange: (skip: number) => void
  /** Re-reads the collection from Discogs; no button without it (first run). */
  onRefresh?: () => void
  /** A sync is running, so a second one can't start. */
  refreshing?: boolean
  /** When the collection was last read from Discogs, already formatted. */
  lastSynced?: string
  onClose?: () => void
  children?: ReactNode
}

export function SettingsForm({
  initial,
  theme,
  onThemeChange,
  onSave,
  groupPressings,
  onGroupPressingsChange,
  pickerSkip,
  onPickerSkipChange,
  onRefresh,
  refreshing = false,
  lastSynced,
  onClose,
  children,
}: SettingsProps) {
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    const username = String(formData.get('username') ?? '').trim()
    const token = String(formData.get('token') ?? '').trim()
    if (!username || !token) return
    onSave({ username, token, theme })
  }

  return (
    <div className="settings-wrap">
      <div className="settings-card">
        {onClose && (
          <button
            type="button"
            className="card-close"
            onClick={onClose}
            aria-label="Close settings"
          >
            <CloseIcon />
          </button>
        )}

        <div className="card-scroll">
          <div className="settings-logo">
            <VinylIcon size={50} />
          </div>
          <h1>Jukebox</h1>
          <p className="settings-sub">Your Discogs collection, beautifully browsable.</p>

          <form onSubmit={handleSubmit} className="settings-form">
            <label htmlFor="username">
              Discogs username
              <input
                type="text"
                id="username"
                name="username"
                defaultValue={initial.username}
                required
                autoComplete="username"
                spellCheck={false}
                placeholder="e.g. your-discogs-user"
              />
            </label>

            <label htmlFor="token">
              Personal access token
              <input
                type="password"
                id="token"
                name="token"
                defaultValue={initial.token}
                required
                autoComplete="current-password"
                placeholder="Create at discogs.com/settings/developers"
              />
              <span className="settings-help">
                <a
                  href="https://www.discogs.com/settings/developers"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Generate a token
                </a>{' '}
                &middot; It stays in this browser. Your Jukebox server only passes
                it on to Discogs, and never stores it.
              </span>
            </label>

            <button type="submit">Load collection</button>
          </form>

          <div className="theme-section">
            <span className="theme-heading">UI style</span>
            <div className="theme-picker" role="radiogroup" aria-label="UI style">
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={theme === t.id}
                  className={`theme-chip${theme === t.id ? ' active' : ''}`}
                  onClick={() => onThemeChange(t.id)}
                >
                  <span className="theme-swatch" style={{ background: t.bg }}>
                    <span className="theme-swatch-dot" style={{ background: t.accent }} />
                  </span>
                  <span className="theme-label">{t.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="theme-section">
            <span className="theme-heading">Collection</span>
            <label className="setting-toggle" htmlFor="group-pressings">
              <input
                id="group-pressings"
                type="checkbox"
                checked={groupPressings}
                onChange={(event) => onGroupPressingsChange(event.target.checked)}
              />
              Group pressings by master
            </label>
            <span className="settings-help">
              Shows one stacked card per album instead of a card per pressing. Open a stack and use
              the arrows to step through its pressings.
            </span>
            {onRefresh && (
              <div className="settings-refresh">
                <button type="button" className="secondary-btn" onClick={onRefresh} disabled={refreshing}>
                  {refreshing ? 'Refreshing…' : 'Refresh from Discogs'}
                </button>
                <span className="settings-help">
                  {lastSynced ? `Last synced ${lastSynced}. ` : ''}
                  Jukebox also checks Discogs each time it opens.
                </span>
              </div>
            )}
          </div>

          <div className="theme-section">
            <span className="theme-heading">Random picker</span>
            <label className="picker-skip" htmlFor="picker-skip">
              Skip the last
              <input
                id="picker-skip"
                type="number"
                min={0}
                max={100}
                step={1}
                value={pickerSkip}
                onChange={(event) =>
                  onPickerSkipChange(event.target.value === '' ? 0 : Number(event.target.value))
                }
              />
              recently played picks
            </label>
            <span className="settings-help">
              The picker avoids the last N picks while the collection still has something else to
              offer. Set it to 0 to allow instant repeats.
            </span>
          </div>

          {children}

          <div className="theme-section">
            <span className="theme-heading">About</span>
            <dl className="settings-about">
              <dt>Build</dt>
              <dd>
                {__BUILD_SHA__ === 'dev' ? (
                  'development build'
                ) : (
                  <>
                    <a href={`https://github.com/${__REPO__}/commit/${__BUILD_SHA__}`} target="_blank" rel="noopener noreferrer">
                      {__BUILD_SHA__.slice(0, 7)}
                    </a>
                    {__BUILD_TIME__ &&
                      ` · ${new Date(__BUILD_TIME__).toLocaleString([], {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`}
                  </>
                )}
              </dd>
              <dt>Source</dt>
              <dd>
                <a href={`https://github.com/${__REPO__}`} target="_blank" rel="noopener noreferrer">
                  {__REPO__}
                </a>
              </dd>
              <dt>Feedback</dt>
              <dd>
                <a href={`https://github.com/${__REPO__}/issues/new?template=bug.yml&version=${__BUILD_SHA__}`} target="_blank" rel="noopener noreferrer">
                  Report an issue
                </a>
              </dd>
              <dt>Made by</dt>
              <dd>
                <a href={`https://github.com/${OWNER}`} target="_blank" rel="noopener noreferrer">
                  {OWNER}
                </a>
              </dd>
              <dt>License</dt>
              <dd>
                {__LICENSE__ ? (
                  <a href={`https://github.com/${__REPO__}/blob/main/LICENSE`} target="_blank" rel="noopener noreferrer">
                    {__LICENSE__}
                  </a>
                ) : (
                  'not chosen yet'
                )}
              </dd>
            </dl>
          </div>
        </div>
      </div>
    </div>
  )
}

// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect } from 'react'
import type { DisplayRelease } from '../utils/collection'
import type { ShelfLocation } from '../utils/cabinet'
import { artistDisplayName, creditedArtists, effectiveYears } from '../utils/collection'
import { useReleaseTracklist } from '../hooks/useReleaseTracklist'
import { useScrollLock } from '../hooks/useScrollLock'
import { useDialog } from '../hooks/useDialog'
import { formatRelativeTime } from '../utils/time'
import { CloseIcon, ChevronIcon, ShuffleIcon } from './icons'

interface ReleaseDetailProps {
  display: DisplayRelease
  token: string
  onClose: () => void
  /** The last few random picks; only passed when the picker opened this view. */
  recentPicks?: RecentPick[]
  /** Opens a pick from the history — deliberately separate from logging. */
  onOpenPick?: (id: number) => void
  /** Steps through the pressings of the open stack, when one is showing. */
  onPrev?: () => void
  onNext?: () => void
  /** 1-based position within the open stack, for the "Pressing x of y" label. */
  position?: { index: number; total: number }
  /** The cabinet's toggles only work once it has loaded. */
  cabinetReady?: boolean
  /** Where the cabinet files this copy; nothing to show while it is on display. */
  location?: ShelfLocation | null
  /** This copy is on display, out of the record cabinet. */
  displayed?: boolean
  /** Puts this copy on display or back in the cabinet; no toggle without it. */
  onToggleDisplayed?: () => void
  /** The cabinet counts this release as a gatefold (two spaces). */
  gatefold?: boolean
  /** Where that call comes from (Discogs or the user), shown under the toggle. */
  gatefoldSource?: string
  /** Flips the sleeve call; vinyl only, no toggle without it. */
  onToggleGatefold?: () => void
  /** Re-rolls the random pick; no shuffle button without it. */
  onPickAnother?: () => void
}

export interface RecentPick {
  id: number
  at: number
  label: string
}

export function ReleaseDetail({
  display,
  token,
  onClose,
  recentPicks,
  onOpenPick,
  onPrev,
  onNext,
  position,
  cabinetReady = true,
  location,
  displayed = false,
  onToggleDisplayed,
  gatefold = false,
  gatefoldSource,
  onToggleGatefold,
  onPickAnother,
}: ReleaseDetailProps) {
  useScrollLock(true)
  const dialogRef = useDialog<HTMLDivElement>(onClose)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft' && onPrev) {
        event.preventDefault()
        onPrev()
      } else if (event.key === 'ArrowRight' && onNext) {
        event.preventDefault()
        onNext()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onPrev, onNext])

  const showStackNav = Boolean(position && position.total > 1 && onPrev && onNext)

  const basic = display.release?.basic_information
  const years = effectiveYears(display)
  const hasMaster = typeof basic?.master_id === 'number' && Boolean(basic?.master_url)

  const formats = basic?.formats ?? []
  const labels = basic?.labels ?? []
  const genres = basic?.genres ?? []
  const styles = basic?.styles ?? []
  const artists = basic?.artists ?? []

  const dateAdded = display.release?.date_added
  const rating = display.release?.rating ?? 0

  const { tracks, loading: tracksLoading, error: tracksError } = useReleaseTracklist(
    display.id,
    token,
  )

  return (
    <div
      ref={dialogRef}
      className="detail-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`${display.artistName} — ${display.title}`}
      onClick={onClose}
    >
      <div className="detail-card" onClick={(event) => event.stopPropagation()}>
        <button
          type="button"
          className="card-close"
          onClick={onClose}
          aria-label="Close release details"
        >
          <CloseIcon />
        </button>

        <div className="card-scroll">
          {showStackNav && position && (
            <div className="detail-stack-nav" role="group" aria-label="Pressings of this master">
              <button
                type="button"
                className="stack-step"
                onClick={onPrev}
                aria-label="Previous pressing"
              >
                <ChevronIcon direction="left" size={16} />
              </button>
              <span className="stack-position">
                Pressing {position.index} of {position.total}
              </span>
              <button
                type="button"
                className="stack-step"
                onClick={onNext}
                aria-label="Next pressing"
              >
                <ChevronIcon direction="right" size={16} />
              </button>
            </div>
          )}

          {display.coverImage && (
            <div className="detail-cover">
              <img src={display.coverImage} alt={`${display.artistName} — ${display.title}`} />
            </div>
          )}

          <h2 className="detail-title">{creditedArtists(artists)}</h2>
          <p className="detail-album">{display.title}</p>

          {years.length > 0 && (
            <div className="detail-years">
              {years.map((line, index) => (
                <span className="detail-year" key={index}>
                  {line.label && <span className="detail-year-label">{line.label}</span>}
                  {line.value}
                </span>
              ))}
            </div>
          )}

          {formats.length > 0 && (
            <div className="detail-section">
              <span className="detail-section-title">Format</span>
              <p className="detail-row">
                {formats
                  .map((format) => {
                    const descriptors = [
                      format.qty && format.qty !== '1' ? `${format.qty} ×` : '',
                      format.name,
                      ...(format.descriptions ?? []),
                    ]
                      .filter(Boolean)
                      .join(' · ')
                    return descriptors
                  })
                  .filter(Boolean)
                  .join(' / ')}
              </p>
            </div>
          )}

          {(onToggleDisplayed || onToggleGatefold) && (
            <div className="detail-section">
              <span className="detail-section-title">Record cabinet</span>
              {location && (
                <div className="detail-location">
                  <p className="detail-row">{location.place}</p>
                  {location.neighbours && <p className="detail-display-hint">{location.neighbours}</p>}
                </div>
              )}
              {onToggleGatefold && (
                <div className="detail-display">
                  <button
                    type="button"
                    className={`cabinet-sleeve-btn${gatefold ? ' active' : ''}`}
                    aria-pressed={gatefold}
                    aria-describedby="detail-gatefold-hint"
                    disabled={!cabinetReady}
                    onClick={onToggleGatefold}
                  >
                    Gatefold
                  </button>
                  <span className="detail-display-hint" id="detail-gatefold-hint">
                    {gatefoldSource}
                  </span>
                </div>
              )}
              {onToggleDisplayed && (
                <div className="detail-display">
                  <button
                    type="button"
                    className={`cabinet-sleeve-btn${displayed ? ' active' : ''}`}
                    aria-pressed={displayed}
                    aria-describedby="detail-display-hint"
                    disabled={!cabinetReady}
                    onClick={onToggleDisplayed}
                  >
                    On display
                  </button>
                  <span className="detail-display-hint" id="detail-display-hint">
                    {displayed
                      ? 'This copy needs no shelf. Press to put it back in the cabinet.'
                      : 'Press if this copy is on display elsewhere, so it needs no shelf.'}
                  </span>
                </div>
              )}
            </div>
          )}

          {labels.length > 0 && (
            <div className="detail-section">
              <span className="detail-section-title">Label</span>
              <p className="detail-row">
                {labels
                  .map((label) => label.name + (label.catno ? ` · ${label.catno}` : ''))
                  .join(' / ')}
              </p>
            </div>
          )}

          {(genres.length > 0 || styles.length > 0) && (
            <div className="detail-section">
              <span className="detail-section-title">Genre</span>
              <div className="detail-chips">
                {genres.map((genre) => (
                  <span className="detail-chip" key={`g-${genre}`}>
                    {genre}
                  </span>
                ))}
                {styles.map((style) => (
                  <span className="detail-chip" key={`s-${style}`}>
                    {style}
                  </span>
                ))}
              </div>
            </div>
          )}

          {artists.length > 0 && (
            <div className="detail-section">
              <span className="detail-section-title">Artists</span>
              <ul className="detail-credits">
                {artists.map((artist, index) => (
                  <li key={index}>
                    {artistDisplayName(artist)}
                    {artist.role && <span className="detail-role"> — {artist.role}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {tracksLoading || tracks ? (
            <div className="detail-section">
              <span className="detail-section-title">Tracklist</span>
              {tracksLoading && !tracks && <p className="tracklist-note">Loading tracklist…</p>}
              {!tracksLoading && tracks && tracks.length === 0 && (
                <p className="tracklist-note">No tracklist available.</p>
              )}
              {tracks && tracks.length > 0 && (
                <ol className="tracklist">
                  {tracks.map((track, index) => (
                    <li className="track" key={index}>
                      {track.position && <span className="track-position">{track.position}</span>}
                      <span className="track-body">
                        <span className="track-title">{track.title || 'Untitled'}</span>
                        {track.artists && track.artists.length > 0 && (
                          <span className="track-artists">{creditedArtists(track.artists)}</span>
                        )}
                      </span>
                      {track.duration && !/^[.\-\s]+$/.test(track.duration) && (
                        <span className="track-duration">{track.duration}</span>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ) : null}

          {tracksError && (
            <p className="tracklist-note">Couldn&apos;t load the tracklist: {tracksError}</p>
          )}

          {recentPicks && recentPicks.length > 0 && (
            <div className="detail-section">
              <span className="detail-section-title">Recent picks</span>
              <ul className="recent-picks">
                {recentPicks.map((pick) => (
                  <li key={`${pick.id}-${pick.at}`}>
                    <button type="button" onClick={() => onOpenPick?.(pick.id)}>
                      <span className="recent-pick-label">{pick.label}</span>
                      <span className="recent-pick-time">{formatRelativeTime(pick.at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="detail-meta">
            {basic?.country && <span>{basic.country}</span>}
            {dateAdded && (
              <span>
                Added {new Date(dateAdded).toLocaleDateString([], {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })}
              </span>
            )}
            {rating > 0 && <span>Rating {rating}/5</span>}
          </div>

          <div className="detail-links">
            <a
              href={`https://www.discogs.com/release/${display.id}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              View release on Discogs ↗
            </a>
            {hasMaster && (
              <a
                href={`https://www.discogs.com/master/${basic?.master_id}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                View master ↗
              </a>
            )}
          </div>
        </div>
      </div>

      {/* The shuffle button floats in the same corner as on the grid, but lives
          inside the sheet so it stays reachable while the page behind is inert. */}
      {onPickAnother && (
        <button
          type="button"
          className="random-fab"
          onClick={(event) => {
            event.stopPropagation()
            onPickAnother()
          }}
          title="Pick another random release"
          aria-label="Pick another random release"
        >
          <ShuffleIcon size={20} />
        </button>
      )}
    </div>
  )
}

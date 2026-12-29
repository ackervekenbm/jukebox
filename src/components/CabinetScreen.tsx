// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sortYear, type DisplayRelease } from '../utils/collection'
import { useScrollLock } from '../hooks/useScrollLock'
import { useDialog } from '../hooks/useDialog'
import type { CabinetStatus, RemovedSlot, UseCabinetResult } from '../hooks/useCabinet'
import { useDiscogsWaitNote } from '../hooks/useDiscogsWait'
import { conflictLabel } from '../utils/cabinet'
import { SIZE_CLASS_LABELS, discCountOf, isGatefold, sizeClassOf, spaceUnitsOf } from '../utils/physical'
import { plural } from '../utils/format'
import { CloseIcon, TrashIcon } from './icons'
import { SegmentedControl } from './SegmentedControl'
import { ARTIST_SORT_OPTIONS } from './sortOptions'
import { useEffect, useRef, useState } from 'react'

const STATUS_TEXT: Record<CabinetStatus, string> = {
  local: 'Saved on this device',
  loading: 'Checking the server…',
  syncing: 'Saving…',
  synced: 'Synced',
  // No connection, or Discogs busy or down: the hook tries again on its own.
  offline: 'Not synced — will retry',
  error: 'Could not sync',
}

/** Expansion key for the "Without a shelf" section; shelf ids look like `slot-1`. */
const UNPLACED_ID = 'unplaced'
const DISPLAYED_ID = 'displayed'

/** A shelf's size, in record spaces: anything a real shelf could plausibly hold. */
const MIN_SHELF_SIZE = 1
const MAX_SHELF_SIZE = 500
const DEFAULT_SHELF_SIZE = '75'

/** A whole number of record spaces in range, or null with the reason shown. */
function parseShelfSize(value: string): number | null {
  const size = Number(value)
  if (value.trim() === '' || !Number.isInteger(size)) return null
  return size >= MIN_SHELF_SIZE && size <= MAX_SHELF_SIZE ? size : null
}

const SHELF_SIZE_ERROR = `Enter a whole number from ${MIN_SHELF_SIZE} to ${MAX_SHELF_SIZE}.`

/** How long "Shelf n removed · Undo" stays up once it is let go. */
const UNDO_MS = 8000

// The main view's in-artist order, with its labels; artists always come first.
/**
 * A shelf's capacity, edited as text so the field can be cleared while typing.
 * Only a valid size reaches the cabinet; anything else is shown as an error
 * until it's fixed, and the field goes back to the saved size when it loses
 * focus.
 */
function CapacityInput({
  shelfName,
  capacity,
  onChange,
}: {
  shelfName: string
  capacity: number
  onChange: (capacity: number) => void
}) {
  // What is being typed, the size from before it, and the size saved for it.
  const [edit, setEdit] = useState<{ text: string; before: number; saved: number } | null>(null)
  // Another size than the one saved here comes from another device, and wins.
  const typing = edit?.saved === capacity ? edit : null
  const draft = typing?.text ?? String(capacity)
  const invalid = parseShelfSize(draft) === null
  const errorId = `${shelfName.replace(/\s+/g, '-').toLowerCase()}-capacity-error`
  return (
    <div className="cabinet-capacity-field">
      <label className="cabinet-slot-capacity">
        <span>Capacity</span>
        <input
          type="number"
          inputMode="numeric"
          min={MIN_SHELF_SIZE}
          max={MAX_SHELF_SIZE}
          aria-label={`Capacity of ${shelfName}`}
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          value={draft}
          onChange={(event) => {
            const text = event.target.value
            const before = typing?.before ?? capacity
            // Deleting "75" passes through a valid 7; emptied, the 75 is back.
            const size = parseShelfSize(text) ?? before
            setEdit({ text, before, saved: size })
            if (size !== capacity) onChange(size)
          }}
          onBlur={() => setEdit(null)}
        />
      </label>
      {invalid && (
        <p className="cabinet-field-error" id={errorId}>
          {SHELF_SIZE_ERROR}
        </p>
      )}
    </div>
  )
}

/** "Shelf n removed · Undo", for a while; longer when pointed at or focused, so it can't vanish under you. */
function UndoMessage({ removed, onUndo, onDone }: { removed: { name: string }; onUndo: () => void; onDone: () => void }) {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (held) return
    const timer = setTimeout(onDone, UNDO_MS)
    return () => clearTimeout(timer)
    // Every removal starts the clock again; a new onDone must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held, removed])
  return (
    <div
      className="cabinet-undo"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={(event) => setHeld(event.currentTarget.contains(document.activeElement))}
      onFocus={() => setHeld(true)}
      onBlur={(event) => setHeld(event.currentTarget.matches(':hover'))}
    >
      <span>{removed.name} removed</span>
      <button type="button" onClick={onUndo}>
        Undo
      </button>
    </div>
  )
}

interface CabinetScreenProps {
  /** The cabinet, loaded and synced by the app so other screens can share it. */
  cabinet: UseCabinetResult
  releases: DisplayRelease[]
  /** The collection has loaded (not enriching, no error); the gatefold scan waits for it. */
  collectionReady?: boolean
  /** Opens a record's detail, where its sleeve and display calls are made. */
  onOpenRelease: (record: DisplayRelease) => void
  onClose: () => void
}

export function CabinetScreen({
  cabinet,
  releases,
  collectionReady = true,
  onOpenRelease,
  onClose,
}: CabinetScreenProps) {
  useScrollLock(true)
  const dialogRef = useDialog<HTMLDivElement>(onClose)
  const {
    options,
    plan,
    sleeves,
    gatefoldScan,
    gatefoldScanError,
    status,
    ready,
    error,
    addSlot,
    updateSlot,
    removeSlot,
    restoreSlot,
    setSort,
    setSeparateSizeClasses,
    displayed,
    retry,
  } = cabinet

  // Without shelves the cabinet is not in use: only the way to start shows.
  const inUse = plan.slots.length > 0
  const placed = Object.keys(plan.placements).length
  const totalCapacity = plan.slots.reduce((total, slot) => total + slot.slot.capacity, 0)
  // Why the release-notes check isn't moving, if it isn't.
  const scanWait = useDiscogsWaitNote(gatefoldScan !== null, gatefoldScan?.done)

  // Screen readers hear the scan start and end, not every step of it.
  const [scanAnnouncement, setScanAnnouncement] = useState('')
  const [scanWasRunning, setScanWasRunning] = useState(false)
  if ((gatefoldScan !== null) !== scanWasRunning) {
    setScanWasRunning(gatefoldScan !== null)
    setScanAnnouncement(
      gatefoldScan !== null ? 'Checking release notes for gatefold sleeves.' : 'Release notes checked.',
    )
  }

  // How to get the sizes apart: every size needs at least a shelf of its own,
  // so with fewer shelves than sizes no capacity helps.
  const displayedKeys = new Set(displayed.map((record) => record.key))
  const sizesInCabinet = new Set(
    releases.filter((record) => !displayedKeys.has(record.key)).map((record) => sizeClassOf(record)),
  ).size
  const shelvesShort = sizesInCabinet - plan.slots.length
  const sizeMixHint =
    shelvesShort > 0
      ? `Each size needs a shelf of its own: add at least ${plural(shelvesShort, 'more shelf', 'more shelves')} to keep them apart.`
      : 'To keep every size on shelves of its own, add a shelf or make one bigger.'

  // Releases, not copies: two copies of one pressing share a sleeve.
  const gatefoldCount = new Set(
    releases.filter((record) => isGatefold(record, sleeves)).map((record) => record.id),
  ).size
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const unplacedExpanded = expanded.has(UNPLACED_ID)
  const displayedExpanded = expanded.has(DISPLAYED_ID)
  const [adding, setAdding] = useState(false)
  // Capacity and remove stay out of the way until asked for.
  const [editing, setEditing] = useState(false)
  const [newCapacity, setNewCapacity] = useState(DEFAULT_SHELF_SIZE)
  const [newCapacityError, setNewCapacityError] = useState(false)
  const [removed, setRemoved] = useState<(RemovedSlot & { name: string }) | null>(null)

  // Focus targets for after a shelf is removed or restored, or the add form
  // closes, so keyboard and screen-reader users aren't dropped on <body>.
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const headerRefs = useRef(new Map<string, HTMLButtonElement>())
  const pendingFocus = useRef<string | 'add' | null>(null)
  useEffect(() => {
    const target = pendingFocus.current
    if (target === null) return
    pendingFocus.current = null
    if (target === 'add') addButtonRef.current?.focus()
    else headerRefs.current.get(target)?.focus()
  })

  const toggleExpanded = (slotId: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(slotId)) next.delete(slotId)
      else next.add(slotId)
      return next
    })
  }

  const closeAdd = () => {
    setAdding(false)
    setNewCapacityError(false)
    pendingFocus.current = 'add'
  }

  const handleAdd = () => {
    const size = parseShelfSize(newCapacity)
    if (size === null) {
      setNewCapacityError(true)
      return
    }
    addSlot(size)
    closeAdd()
  }

  const handleRemove = (slotId: string, name: string) => {
    const index = plan.slots.findIndex((entry) => entry.slot.id === slotId)
    const result = removeSlot(slotId)
    if (!result) return
    setRemoved({ ...result, name })
    // A new shelf can reuse the id later; it shouldn't open already expanded.
    setExpanded((current) => {
      const next = new Set(current)
      next.delete(slotId)
      return next
    })
    // Focus the shelf that takes its place, else the one before, else "Add shelf".
    const neighbour = plan.slots[index + 1] ?? plan.slots[index - 1]
    pendingFocus.current = neighbour ? neighbour.slot.id : 'add'
  }

  const handleUndo = () => {
    if (!removed) return
    restoreSlot(removed)
    pendingFocus.current = removed.slot.id
    setRemoved(null)
  }

  // Title and artist get the row; the sleeve and display calls live in the
  // release detail a tap opens (#173). Only a record that takes more than one
  // space carries a mark, with its reason (discs or sleeve) spelled out.
  const recordRow = (record: DisplayRelease) => {
    const units = spaceUnitsOf(record, sleeves)
    const discs = discCountOf(record)
    const year = sortYear(record)
    return (
      <li key={record.key}>
        <button type="button" className="cabinet-record" onClick={() => onOpenRelease(record)}>
          {record.thumb ? (
            <img className="cabinet-record-art" src={record.thumb} alt="" loading="lazy" />
          ) : (
            <span className="cabinet-record-art placeholder" aria-hidden="true" />
          )}
          <span className="cabinet-record-text">
            <span className="cabinet-record-title">{record.title}</span>
            <span className="cabinet-record-artist">{record.artistName}</span>
          </span>
          {year > 0 && <span className="cabinet-record-year">{year}</span>}
          {units > 1 && (
            <span className="cabinet-record-space">
              <span aria-hidden="true">{units}×</span>
              <span className="cabinet-visually-hidden">
                {discs > 1 ? `${discs} discs` : `${units} spaces`}
              </span>
            </span>
          )}
        </button>
      </li>
    )
  }

  return (
    <div
      ref={dialogRef}
      className="detail-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Record cabinet"
      onClick={onClose}
    >
      <div className="detail-card cabinet-card" onClick={(event) => event.stopPropagation()}>
        <button type="button" className="card-close" onClick={onClose} aria-label="Close cabinet">
          <CloseIcon />
        </button>

        {/* Above the scroll, like the stats title, so it stays in view. */}
        <div className="cabinet-top">
          <header className="cabinet-head">
            <h2 className="cabinet-name">Record Cabinet</h2>
            <span className={`cabinet-sync ${status}`} aria-live="polite">
              {STATUS_TEXT[status]}
            </span>
          </header>

          <p className="cabinet-summary">
            {plural(releases.length, 'release')}
            {inUse && ` · ${placed.toLocaleString()} placed`}
            {inUse && plan.unplaced.length > 0 && ` · ${plan.unplaced.length.toLocaleString()} without a shelf`}
            {inUse && displayed.length > 0 && ` · ${displayed.length.toLocaleString()} on display`}
          </p>
        </div>

        <div className="card-scroll">
          {/* A disabled fieldset disables every control in it. */}
          <fieldset className="cabinet-settings" aria-label="Cabinet settings" disabled={!ready}>
            {inUse && (
              <>
                <div className="cabinet-setting">
                  <div className="cabinet-setting-text">
                    <span className="cabinet-setting-title" id="cabinet-order-title">
                      Order within each artist
                    </span>
                    <span className="cabinet-setting-hint">
                      Artists are always filed by name, like the main view.
                    </span>
                  </div>
                  <SegmentedControl
                    className="sort-toggle cabinet-segmented"
                    aria-labelledby="cabinet-order-title"
                    options={ARTIST_SORT_OPTIONS}
                    value={options.sort}
                    onChange={setSort}
                  />
                </div>

                <div className="cabinet-setting">
                  <div className="cabinet-setting-text">
                    <span className="cabinet-setting-title" id="cabinet-sizes-title">
                      Separate record sizes
                    </span>
                    <span className="cabinet-setting-hint" id="cabinet-sizes-hint">
                      Give 12&quot;, box sets, 10&quot;, 7&quot; and other formats shelves of their own, in that order.
                    </span>
                  </div>
                  <label className="cabinet-switch">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={options.separateSizeClasses}
                      onChange={(event) => setSeparateSizeClasses(event.target.checked)}
                      aria-labelledby="cabinet-sizes-title"
                      aria-describedby="cabinet-sizes-hint"
                    />
                    <span className="cabinet-switch-track" aria-hidden="true" />
                  </label>
                </div>

                <div className="cabinet-setting">
                  <div className="cabinet-setting-text">
                    <span className="cabinet-setting-title">Gatefolds</span>
                    {/* Not a live region: it counts up about once a second while the
                        scan runs. The status below announces only start and end. */}
                    <span className="cabinet-setting-hint">
                      {gatefoldScan
                        ? `Checking release notes: ${gatefoldScan.done.toLocaleString()} of ${gatefoldScan.total.toLocaleString()} records${scanWait ? ` — ${scanWait}` : ''}`
                        : gatefoldScanError
                          ? gatefoldScanError
                          : !collectionReady
                            ? 'Release notes are checked once your collection has loaded.'
                            : 'Read from each record\'s format and release notes. Open a record to correct it.'}
                    </span>
                    <span className="cabinet-visually-hidden" role="status" aria-label="Release notes check">
                      {scanAnnouncement}
                      {/* A pause is worth hearing too: it explains why nothing moves. */}
                      {scanWait && ` Now ${scanWait}.`}
                    </span>
                    {gatefoldScan && (
                      <progress
                        className="cabinet-progress"
                        value={gatefoldScan.done}
                        max={gatefoldScan.total}
                        aria-label="Release notes checked"
                      />
                    )}
                  </div>
                  <span className="cabinet-setting-value">
                    {plural(gatefoldCount, 'gatefold')}
                  </span>
                </div>
              </>
            )}

            <div className="cabinet-setting">
              <div className="cabinet-setting-text">
                <span className="cabinet-setting-title">Shelves</span>
                <span className="cabinet-setting-hint">
                  {!inUse
                    ? '0 shelves'
                    : `${plural(plan.slots.length, 'shelf', 'shelves')} · ${plural(totalCapacity, 'record space')}`}
                </span>
              </div>
              {adding ? (
                <div className="cabinet-add-form">
                  <div className="cabinet-add">
                    <label className="cabinet-slot-capacity">
                      <span>Shelf size</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={MIN_SHELF_SIZE}
                        max={MAX_SHELF_SIZE}
                        aria-label="Shelf size"
                        aria-invalid={newCapacityError}
                        aria-describedby={newCapacityError ? 'cabinet-new-size-error' : undefined}
                        value={newCapacity}
                        onChange={(event) => {
                          setNewCapacity(event.target.value)
                          setNewCapacityError(false)
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') handleAdd()
                          if (event.key === 'Escape') {
                            event.preventDefault() // closes the form, not the cabinet
                            closeAdd()
                          }
                        }}
                        autoFocus
                      />
                    </label>
                    <button type="button" className="cabinet-primary-btn" onClick={handleAdd}>
                      Add
                    </button>
                    <button type="button" className="secondary-btn" onClick={closeAdd}>
                      Cancel
                    </button>
                  </div>
                  {newCapacityError && (
                    <p className="cabinet-field-error" id="cabinet-new-size-error" role="alert">
                      {SHELF_SIZE_ERROR}
                    </p>
                  )}
                </div>
              ) : (
                <div className="cabinet-shelf-actions">
                  {inUse && (
                    <button
                      type="button"
                      className="secondary-btn"
                      aria-pressed={editing}
                      onClick={() => setEditing(!editing)}
                    >
                      {editing ? 'Done' : 'Edit shelves'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="cabinet-primary-btn"
                    ref={addButtonRef}
                    onClick={() => {
                      setNewCapacity(DEFAULT_SHELF_SIZE)
                      setAdding(true)
                    }}
                  >
                    Add shelf
                  </button>
                </div>
              )}
            </div>
          </fieldset>

          {error && (
            <div className="sync-banner error" role="alert">
              {error}
              <button type="button" onClick={retry}>
                Retry
              </button>
            </div>
          )}

          {inUse && plan.conflicts.length > 0 && (
            <ul className="cabinet-conflicts" aria-label="Cabinet warnings">
              {plan.conflicts.map((conflict, index) => (
                <li key={`${conflict.type}-${index}`} className={`cabinet-conflict ${conflict.type}`}>
                  {conflictLabel(conflict)}
                </li>
              ))}
            </ul>
          )}
          {/* Sharing a shelf is the best layout this much space allows; say how
              to get the sizes fully apart, since the chip alone reads like an error. */}
          {plan.conflicts.some((conflict) => conflict.type === 'size-mix') && (
            <p className="cabinet-hint cabinet-conflict-hint">{sizeMixHint}</p>
          )}

          <div className="cabinet-slots">
            {!inUse && ready && (
              <p className="cabinet-empty cabinet-no-shelves">
                No shelves yet. Add a shelf to start laying out your records.
              </p>
            )}

            {plan.slots.map((slot, index) => {
              const isExpanded = expanded.has(slot.slot.id)
              // Shelves are numbered by position, so the numbers stay 1…n after
              // a shelf is removed.
              const shelfName = `Shelf ${index + 1}`
              const fill = `${slot.used.toLocaleString()} of ${slot.slot.capacity.toLocaleString()} spaces used`
              const sizeTag =
                slot.sizeClass !== null && slot.sizeClass !== 'mixed'
                  ? SIZE_CLASS_LABELS[slot.sizeClass]
                  : null
              const mixedTag = slot.sizeClass === 'mixed' && options.separateSizeClasses
              // Spoken as one phrase with pauses; the visible parts would otherwise
              // run together ("Shelf 12 of 75…" reads as shelf 12).
              const headerLabel = [shelfName, fill, sizeTag, mixedTag && 'Mixed sizes']
                .filter(Boolean)
                .join(', ')
              return (
                <section key={slot.slot.id} className="cabinet-slot">
                  <button
                    type="button"
                    className="cabinet-slot-toggle"
                    ref={(element) => {
                      if (element) headerRefs.current.set(slot.slot.id, element)
                      else headerRefs.current.delete(slot.slot.id)
                    }}
                    onClick={() => toggleExpanded(slot.slot.id)}
                    aria-label={headerLabel}
                    aria-expanded={isExpanded}
                    aria-controls={isExpanded ? `cabinet-slot-${slot.slot.id}` : undefined}
                  >
                    <span className="cabinet-slot-toggle-label">{shelfName}</span>
                    {/* One fill count: spaces used of capacity. It only differs from
                        the record count by gatefolds, which say "2 spaces" inside. */}
                    <span className="cabinet-slot-count">
                      {slot.used.toLocaleString()} / {slot.slot.capacity.toLocaleString()} spaces
                    </span>
                    {sizeTag && <span className="cabinet-tag">{sizeTag}</span>}
                    {mixedTag && <span className="cabinet-tag warn">Mixed sizes</span>}
                    <span className="cabinet-slot-chevron">{isExpanded ? '▾' : '▸'}</span>
                  </button>

                  {editing && (
                    <div className="cabinet-slot-tools">
                      <CapacityInput
                        shelfName={shelfName}
                        capacity={slot.slot.capacity}
                        onChange={(capacity) => updateSlot(slot.slot.id, { capacity })}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => handleRemove(slot.slot.id, shelfName)}
                        title="Remove shelf"
                        aria-label={`Remove ${shelfName}`}
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  )}

                  {isExpanded && (
                    <div id={`cabinet-slot-${slot.slot.id}`} className="cabinet-slot-body">
                      {slot.records.length === 0 ? (
                        <p className="cabinet-empty">Nothing on this shelf yet.</p>
                      ) : (
                        <ul className="cabinet-records">
                          {slot.records.map((record) => recordRow(record.display))}
                        </ul>
                      )}
                    </div>
                  )}
                </section>
              )
            })}

            {inUse && plan.unplaced.length > 0 && (
              <section className="cabinet-slot cabinet-unplaced">
                <button
                  type="button"
                  className="cabinet-slot-toggle"
                  onClick={() => toggleExpanded(UNPLACED_ID)}
                  aria-label={`Without a shelf, ${plural(plan.unplaced.length, 'record')}`}
                  aria-expanded={unplacedExpanded}
                  aria-controls={unplacedExpanded ? 'cabinet-unplaced' : undefined}
                >
                  <span className="cabinet-slot-toggle-label">Without a shelf</span>
                  <span className="cabinet-slot-count">{plural(plan.unplaced.length, 'record')}</span>
                  <span className="cabinet-slot-chevron">{unplacedExpanded ? '▾' : '▸'}</span>
                </button>

                {unplacedExpanded && (
                  <div id="cabinet-unplaced" className="cabinet-slot-body">
                    <p className="cabinet-hint">
                      These do not fit anywhere yet — add a shelf or make one bigger.
                    </p>
                    <ul className="cabinet-records">
                      {plan.unplaced.map((record) => recordRow(record))}
                    </ul>
                  </div>
                )}
              </section>
            )}

            {inUse && displayed.length > 0 && (
              <section className="cabinet-slot cabinet-unplaced">
                <button
                  type="button"
                  className="cabinet-slot-toggle"
                  onClick={() => toggleExpanded(DISPLAYED_ID)}
                  aria-label={`On display, ${plural(displayed.length, 'record')}`}
                  aria-expanded={displayedExpanded}
                  aria-controls={displayedExpanded ? 'cabinet-displayed' : undefined}
                >
                  <span className="cabinet-slot-toggle-label">On display</span>
                  <span className="cabinet-slot-count">{plural(displayed.length, 'record')}</span>
                  <span className="cabinet-slot-chevron">{displayedExpanded ? '▾' : '▸'}</span>
                </button>

                {displayedExpanded && (
                  <div id="cabinet-displayed" className="cabinet-slot-body">
                    <p className="cabinet-hint">
                      Displayed elsewhere, so they need no shelf. Open one to put it back on a shelf.
                    </p>
                    <ul className="cabinet-records">
                      {displayed.map((record) => recordRow(record))}
                    </ul>
                  </div>
                )}
              </section>
            )}
          </div>

          {/* Always rendered, so screen readers announce the message when it appears. */}
          <div className="cabinet-undo-region" role="status" aria-label="Removed shelf">
            {removed && (
              <UndoMessage removed={removed} onUndo={handleUndo} onDone={() => setRemoved(null)} />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

/** "1 record", "3 records", "1,204 shelves": a count with its noun. */
export function plural(count = 0, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

/** A moment in the viewer's locale, e.g. "Dec 27, 14:05". With the day: an installed app can stay open, or offline, for days. */
export function formatTime(ts: number): string {
  return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

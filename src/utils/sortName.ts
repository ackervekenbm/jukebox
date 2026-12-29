// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

// Strips leading English articles so "The Menzingers" files under "M".
// Only before a space, brackets and quotes aside: the "a" of "a-ha" is part of the name.
const ARTICLE_PATTERN = /^[^\p{L}\p{N}]*(a|an|the)[)\]"”’']*\s+/u
// Collapse punctuation/whitespace to a single space (digits and letters kept).
const CLEAN_PATTERN = /[^\p{L}\p{N}]+/gu

/** Lower case without accents ("Björk" → "bjork"), for sorting and searching alike. */
export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

export function makeSortKey(name: string): string {
  const folded = foldText(name)
  const clean = (text: string) => text.replace(CLEAN_PATTERN, ' ').trim()
  return clean(folded.replace(ARTICLE_PATTERN, '')) || clean(folded)
}

export function sortLetter(key: string): string {
  const first = key.charAt(0)
  if (!first) return '?'
  if (/[0-9]/.test(first)) return '#'
  return first.toUpperCase()
}

// One collator for every comparison. `a.localeCompare(b, 'en', options)` is
// defined to compare exactly like this, but sets up a new collator on each
// call, and sorting a large collection makes hundreds of thousands of them.
const SORT_COLLATOR = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

export function compareSortKeys(a: string, b: string): number {
  return SORT_COLLATOR.compare(a, b)
}
// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

//! Escape Text Before Injecting As HTML
function escapeHtml(value: unknown): string {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

//! Separators
// Splitting on commas alone turned every title that contains one into two
// queries, and "Hey, Soul Sister" then returned two confident wrong matches
// rather than one right one. So the separator is the user's choice, and the
// default reads the text.
type Separator = 'newline' | 'comma' | 'semicolon'

const SEPARATORS = {
    newline: /\r?\n+/,
    comma: ',',
    semicolon: ';'
}

const AUTO = 'auto'

const LIST_MARKER = /^(?:\d+[.)]\s+|[•*]\s+)/

// Auto takes newlines whenever the text has any, because one song per line
// cannot be ambiguous, whereas a comma is as likely to be inside a title as
// between two. A list that really is comma separated and merely wraps is
// what the explicit choice is for.
function detect(text: string): Separator {
    return SEPARATORS.newline.test(text) ? 'newline' : 'comma'
}

// Someone writing one song per line often still puts a comma at the end of
// each, or pastes a numbered or bulleted tracklist straight from a blog or
// playlist. Plain numbers ("1979", "99 Luftballons") and leading hyphens
// ("-Ame-") stay untouched because a list marker always carries a dot, a
// closing parenthesis or a bullet followed by whitespace.
function trimEntry(entry: unknown, mode: Separator): string {
    const trimmed = String(entry).trim()
    return mode === 'newline'
        ? trimmed
              .replace(LIST_MARKER, '')
              .replace(/[,;]+$/, '')
              .trim()
        : trimmed
}

//! Collect Songs From Textarea
function textToArray(text: unknown, separator: string = AUTO): string[] {
    const source = String(text ?? '').trim()
    if (source.length === 0) return []

    const mode: Separator =
        separator === 'newline' || separator === 'comma' || separator === 'semicolon'
            ? separator
            : detect(source)

    const entries = source
        .split(SEPARATORS[mode])
        .map((entry) => trimEntry(entry, mode))
        .filter((entry) => entry.length > 0)

    return withoutRepeats(entries)
}

// Case does not make a song different, and the first spelling is kept.
function withoutRepeats(entries: string[]): string[] {
    const seen = new Set()
    return entries.filter((entry) => {
        const key = entry.toLowerCase()
        if (seen.has(key)) return false
        seen.add(key)
        return true
    })
}

export { escapeHtml, textToArray, withoutRepeats, SEPARATORS, AUTO }

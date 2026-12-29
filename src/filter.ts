// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { SongRow } from './types.js'
import { camelotNumber, mixesWith } from './camelot.js'

//! Searchable Fields
const TEXT_FIELDS = [
    'query',
    'title',
    'author',
    'album',
    'label',
    'musicalKey',
    'disambiguation'
] as const

const LIST_FIELDS = ['wikiGenres', 'deezerGenres', 'tags'] as const

//! Status Predicates
// "Worth checking" gathers the three ways a found row can still deserve a
// second look: a loose Deezer match score, the two catalogues disagreeing
// on the recording's length, or MusicBrainz noting a non-standard take.
function matchesStatus(row: SongRow | null, status: string): boolean {
    if (!row || typeof row !== 'object') return false
    if (status === 'found') return row.found === true
    if (status === 'missed') return !row.found
    if (status === 'incomplete') return row.incomplete === true || Boolean(row.error)
    if (status === 'check') {
        return (
            row.found === true &&
            (row.matchConfidence === 'low' ||
                row.durationDisagrees === true ||
                Boolean(row.disambiguation))
        )
    }
    return true
}

//! Text Search
function matchesQuery(row: SongRow, needle: string): boolean {
    if (!needle) return true

    // "1A" is a key, not the end of "11A".
    if (camelotNumber(needle.toUpperCase()) !== null) return row.camelotKey === needle.toUpperCase()

    for (const field of TEXT_FIELDS) {
        const value = row[field]
        if (typeof value === 'string' && value.toLowerCase().includes(needle)) {
            return true
        }
    }

    for (const field of LIST_FIELDS) {
        const values = row[field]
        if (!Array.isArray(values)) continue
        for (const item of values) {
            if (typeof item === 'string' && item.toLowerCase().includes(needle)) {
                return true
            }
        }
    }

    return false
}

//! Filter Rows
export interface FilterOptions {
    status?: string
    query?: string
    minBpm?: number | null
    maxBpm?: number | null
    // Keeps only songs that mix cleanly with this one, and the song itself.
    mixWith?: SongRow | null
}

// A song with no known tempo cannot be shown to be in range, so asking for a
// range leaves it out.
function matchesTempo(row: SongRow, minBpm: number | null, maxBpm: number | null): boolean {
    if (minBpm === null && maxBpm === null) return true
    if (typeof row.bpm !== 'number') return false
    return row.bpm >= (minBpm ?? 0) && row.bpm <= (maxBpm ?? Infinity)
}

function filterRows(
    rows: (SongRow | null)[] | null | undefined,
    options: FilterOptions | null = {}
): SongRow[] {
    const list = Array.isArray(rows) ? rows : []
    const { status = 'all', query = '', minBpm = null, maxBpm = null, mixWith = null } = options || {}
    const needle = String(query ?? '')
        .trim()
        .toLowerCase()

    return list.filter(
        (row): row is SongRow =>
            !!row &&
            matchesStatus(row, status) &&
            matchesQuery(row, needle) &&
            matchesTempo(row, minBpm, maxBpm) &&
            (!mixWith || row === mixWith || mixesWith(mixWith, row))
    )
}

export { filterRows, TEXT_FIELDS, LIST_FIELDS }

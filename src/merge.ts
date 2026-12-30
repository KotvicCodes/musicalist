// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { SongRow } from './types.js'
import { compareDurations } from './duration.js'

//! Looking A Song Up Again
// A second lookup starts from nothing and may end early or find a service down
// that answered the first time. What was already known is worth more than a
// blank, so it stays until the new run has something to put in its place.

const isBlank = (value: unknown): boolean =>
    value === null ||
    value === undefined ||
    (typeof value === 'object' && Object.keys(value).length === 0)

// `pending` means more may still arrive for this row.
export function keepKnown(before: SongRow | null, after: SongRow, pending: boolean): SongRow {
    if (!before?.found) return after

    // The search itself failed, which says nothing about the song.
    if (after.error) return { ...before, incomplete: true, error: after.error }

    // A finished answer stands on its own, and so does one about another song.
    if (!pending && !after.incomplete) return after
    if (!after.found || after.deezerUrl !== before.deezerUrl) return after

    const known = Object.entries(before).filter(
        ([field, value]) => !isBlank(value) && isBlank(after[field as keyof SongRow])
    )
    const row: SongRow = { ...after, ...Object.fromEntries(known), error: null }

    // Worked out from two fields that may now come from different runs.
    return { ...row, ...compareDurations(row.durationMs, row.mbDurationMs) }
}

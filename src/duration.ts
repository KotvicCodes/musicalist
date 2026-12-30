// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { DurationComparison } from './types.js'

//! Duration Cross-check
// A studio original and a live take of the same song rarely agree within a few
// seconds. Deezer's duration and MusicBrainz's are both already in hand, so
// comparing them is the cheapest wrong-match detector there is: no request, no
// heuristic, just two independent sources disagreeing about the same recording.
const DURATION_TOLERANCE_MS = 5000

export function compareDurations(deezerMs: unknown, mbMs: unknown): DurationComparison {
    if (typeof deezerMs !== 'number' || typeof mbMs !== 'number' || deezerMs <= 0 || mbMs <= 0) {
        return { durationGapMs: null, durationDisagrees: null }
    }

    const gap = Math.abs(deezerMs - mbMs)
    return { durationGapMs: gap, durationDisagrees: gap > DURATION_TOLERANCE_MS }
}

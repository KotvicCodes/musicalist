// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Counts } from '../types.js'

//! Why
// Deezer's `rank` says how popular a song is on Deezer. This says how much it
// has actually been listened to, by how many people, across everyone submitting
// listens to ListenBrainz. It is platform-neutral where Deezer's number is not,
// and it is keyed by the MusicBrainz recording id the enrichment step has
// already resolved, so there is no matching to do.
//
// It is also the cheapest addition in the app by a wide margin: the endpoint
// takes a batch, so an entire list costs one request rather than one per song.

//! Constants
const API_BASE = 'https://api.listenbrainz.org/1'

import { version } from '../../package.json'
const USER_AGENT = `Musicalist/${version} ( https://github.com/KotvicCodes/Musicalist )`

const REQUEST_TIMEOUT_MS = 15000

// Well under the documented ceiling, so even a list far longer than anything
// this app is used for costs a handful of requests rather than hundreds. No
// throttle: at one request per run there is nothing to pace.
const BATCH_SIZE = 100

//! Request
// "Nobody has listened" and "ListenBrainz did not answer" look the same on a row
// but only the second is worth trying again, so an outage throws and a refusal of
// this particular question is null.
class UnavailableError extends Error {
    constructor() {
        super('ListenBrainz did not answer.')
        this.name = 'UnavailableError'
    }
}

async function request(
    path: string,
    payload: { recording_mbids: string[] },
    signal?: AbortSignal
): Promise<unknown> {
    try {
        const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        const response = await fetch(`${API_BASE}${path}`, {
            method: 'POST',
            headers: {
                'User-Agent': USER_AGENT,
                Accept: 'application/json',
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload),
            signal: signal ? AbortSignal.any([signal, deadline]) : deadline
        })
        if (response.status === 429 || response.status >= 500) throw new UnavailableError()
        return response.ok ? await response.json() : null
    } catch {
        throw new UnavailableError()
    }
}

//! Extraction
// A recording nobody has submitted a listen for comes back at zero, which is a
// real answer and not a gap, so it is kept as zero. A recording the endpoint
// says nothing about at all is the gap, and stays null.
function extractCounts(body: unknown): Map<string, Counts> {
    const counts = new Map<string, Counts>()
    if (!Array.isArray(body)) return counts

    for (const entry of body) {
        if (!entry || typeof entry.recording_mbid !== 'string') continue

        counts.set(entry.recording_mbid, {
            listenCount: typeof entry.total_listen_count === 'number' ? entry.total_listen_count : null,
            listenerCount: typeof entry.total_user_count === 'number' ? entry.total_user_count : null
        })
    }
    return counts
}

//! Public Lookup
// Takes every recording id in the run and hands back a Map keyed by id.
async function popularity(
    recordingIds: (string | null | undefined)[] | null,
    signal?: AbortSignal
): Promise<Map<string, Counts>> {
    const ids = [...new Set((recordingIds || []).filter((id): id is string => !!id))]
    const counts = new Map<string, Counts>()
    if (ids.length === 0) return counts

    for (let start = 0; start < ids.length; start += BATCH_SIZE) {
        if (signal && signal.aborted) break

        const batch = ids.slice(start, start + BATCH_SIZE)
        const body = await request('/popularity/recording', { recording_mbids: batch }, signal)

        for (const [id, entry] of extractCounts(body)) counts.set(id, entry)
    }

    return counts
}

//! Export
export { UnavailableError, popularity, extractCounts, BATCH_SIZE }

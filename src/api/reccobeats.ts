// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { AudioFeatures, FeatureField } from '../types.js'

//! Why
// Energy, danceability and valence for songs of any age. AcousticBrainz stopped
// in 2022 and never had an energy figure, and Deezer has no tempo for a good
// third of its catalogue. ReccoBeats publishes all of these openly, keyed by the
// ISRC Deezer has already supplied, so there is no matching to do and nothing
// but the recording code leaves the machine.

//! Import
import { createLimiter, sleep } from './limiter.js'
import { keyName } from '../camelot.js'
import { version } from '../../package.json'

//! Constants
const API_BASE = 'https://api.reccobeats.com/v1'
const USER_AGENT = `Musicalist/${version} ( https://github.com/KotvicCodes/Musicalist )`

// The endpoint takes 40 ids, but a popular song is listed under hundreds of
// releases and every one comes back, so a half batch keeps the answer small.
const BATCH_SIZE = 20

const MIN_GAP_MS = 250
const MAX_IN_FLIGHT = 2
const REQUEST_TIMEOUT_MS = 15000

// No published rate limit, only a promise to answer 429 with a Retry-After.
const MAX_ATTEMPTS = 3
const RETRY_WAIT_MS = 2000
const MAX_RETRY_WAIT_MS = 15000

const FEATURE_FIELDS: FeatureField[] = [
    'energy',
    'danceability',
    'valence',
    'acousticness',
    'instrumentalness',
    'liveness',
    'speechiness'
]

//! Request
class UnavailableError extends Error {
    constructor() {
        super('ReccoBeats did not answer.')
        this.name = 'UnavailableError'
    }
}

const limiter = createLimiter(MIN_GAP_MS, MAX_IN_FLIGHT)

async function request(
    path: string,
    signal?: AbortSignal,
    { retryWaitMs = RETRY_WAIT_MS } = {}
): Promise<unknown> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        const result = await limiter
            .run(
                async () => {
                    const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
                    const response = await fetch(`${API_BASE}${path}`, {
                        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
                        signal: signal ? AbortSignal.any([signal, deadline]) : deadline
                    })
                    if (response.status === 429 || response.status >= 500) {
                        const seconds = Number(response.headers.get('retry-after'))
                        return { waitMs: seconds > 0 ? seconds * 1000 : retryWaitMs * attempt }
                    }
                    return { body: response.ok ? await response.json() : null }
                },
                { signal }
            )
            .catch(() => {
                throw new UnavailableError()
            })

        if (result.waitMs === undefined) return result.body

        // The other requests wait even when this one has run out of attempts.
        const waitMs = Math.min(result.waitMs, MAX_RETRY_WAIT_MS)
        limiter.pause(waitMs)
        if (attempt === MAX_ATTEMPTS) break
        await sleep(waitMs, signal)
        if (signal?.aborted) break
    }
    throw new UnavailableError()
}

//! Extraction
export function emptyAudioFeatures(): AudioFeatures {
    return {
        energy: null,
        danceability: null,
        valence: null,
        acousticness: null,
        instrumentalness: null,
        liveness: null,
        speechiness: null,
        loudnessDb: null,
        featuresBpm: null,
        featuresKey: null
    }
}

const finite = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null

// Anything outside 0 to 1 is not a reading of these fields, so it is dropped
// rather than clamped into something that looks like one.
const ratio = (value: unknown): number | null => {
    const number = finite(value)
    return number !== null && number >= 0 && number <= 1 ? Math.round(number * 1000) / 1000 : null
}

export function extractAudioFeatures(entry: Record<string, unknown>): AudioFeatures {
    const features = emptyAudioFeatures()
    for (const field of FEATURE_FIELDS) features[field] = ratio(entry[field])

    const tempo = finite(entry.tempo)
    const loudness = finite(entry.loudness)
    return {
        ...features,
        loudnessDb: loudness === null ? null : Math.round(loudness * 10) / 10,
        featuresBpm: tempo !== null && tempo > 0 ? Math.round(tempo * 10) / 10 : null,
        featuresKey: keyName(entry.key, entry.mode)
    }
}

//! Public Lookup
// One entry per ISRC. A song released many times comes back many times with the
// same figures to within a rounding error, so the first stands for all of them.
export async function audioFeatures(
    isrcs: string[],
    signal?: AbortSignal,
    options?: { retryWaitMs?: number }
): Promise<Map<string, AudioFeatures>> {
    const features = new Map<string, AudioFeatures>()

    for (let start = 0; start < isrcs.length; start += BATCH_SIZE) {
        const batch = isrcs.slice(start, start + BATCH_SIZE)
        const ids = batch.map(encodeURIComponent).join(',')
        const body = await request(`/audio-features?ids=${ids}`, signal, options)

        const content =
            body && typeof body === 'object' && 'content' in body && Array.isArray(body.content)
                ? body.content
                : []
        for (const entry of content) {
            if (!entry || typeof entry.isrc !== 'string' || features.has(entry.isrc)) continue
            features.set(entry.isrc, extractAudioFeatures(entry))
        }
    }
    return features
}

export { UnavailableError, request, BATCH_SIZE }

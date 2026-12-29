// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ArchiveResponse } from './types.js'
import type { AudioAnalysis, Features, MoodField } from '../types.js'
import { createLimiter } from './limiter.js'

//! Constants
const API_BASE = 'https://acousticbrainz.org/api/v1'

import { version } from '../../package.json'
const USER_AGENT = `Musicalist/${version} ( https://github.com/KotvicCodes/Musicalist )`

// AcousticBrainz publishes no rate limit, but it is a volunteer archive, so
// calls are spaced and only two may be open at once.
const MIN_GAP_MS = 250
const MAX_IN_FLIGHT = 2

// The bulk endpoints take up to 25 recordings, but the archive answers large
// batches slowly enough to run into the deadline below.
const BATCH_SIZE = 10

// The archive has long spells of accepting connections and never answering. Two
// silent requests in a row are taken as one of those, and the rest of the run
// goes without mood rather than waiting out a deadline per batch.
const MAX_SILENT = 2

// Asking for these alone keeps a low-level answer to a few hundred bytes per
// recording, where the full document runs to tens of kilobytes.
const LOW_LEVEL_FIELDS = [
    'tonal.key_key',
    'tonal.key_scale',
    'tonal.key_strength',
    'rhythm.bpm',
    'rhythm.beats_count',
    'lowlevel.average_loudness',
    'lowlevel.dynamic_complexity'
].join(';')

// Same reasoning as the other two clients: Node's fetch has no deadline of its
// own, and mood is the most optional data in the app, so a slow answer should
// cost the row its mood rather than cost the run its progress.
const REQUEST_TIMEOUT_MS = 8000

// Every classifier is a two-class model, and `all` carries the probability of
// each class by name. Reading the positive class straight out of `all` is what
// keeps the sign honest: the sibling `probability` field is confidence in
// whichever label won, so a track that is 88% *not* happy reports 0.879 there
// and would read as overwhelmingly happy if taken at face value.
const FEATURES: Record<MoodField, [string, string]> = {
    archiveDanceability: ['danceability', 'danceable'],
    moodHappy: ['mood_happy', 'happy'],
    moodSad: ['mood_sad', 'sad'],
    moodAggressive: ['mood_aggressive', 'aggressive'],
    moodRelaxed: ['mood_relaxed', 'relaxed'],
    moodParty: ['mood_party', 'party'],
    moodAcoustic: ['mood_acoustic', 'acoustic'],
    moodElectronic: ['mood_electronic', 'electronic'],
    instrumental: ['voice_instrumental', 'instrumental'],
    // Bright against dark, and tonal against atonal. Both are two-class models
    // in the same response as the moods, read the same way, and neither falls
    // under the exclusion below: they describe the sound rather than trying to
    // name a category the model was never trained broadly enough to name.
    timbreBright: ['timbre', 'bright'],
    tonal: ['tonal_atonal', 'tonal']
}

// Multi-class models, where the answer is which label won rather than a
// probability, so they cannot be read out of `all` the way the two-class models
// above are.
const LABELS: Record<'moodCluster', string> = {
    moodCluster: 'moods_mirex'
}

// MIREX names its classes Cluster1 to Cluster5, which says nothing on its own.
// These are the adjectives each cluster was trained on, reduced to the one that
// carries the group.
const MOOD_CLUSTERS: Record<string, string> = {
    Cluster1: 'rousing',
    Cluster2: 'cheerful',
    Cluster3: 'wistful',
    Cluster4: 'quirky',
    Cluster5: 'intense'
}

// The genre and gender classifiers are deliberately not read. They are trained
// on small sets and are visibly unreliable: the archive files "Smells Like Teen
// Spirit" as trance. MusicBrainz already supplies real genres with community
// vote weights, so a worse second opinion would only muddy them.
//
// ismir04_rhythm is excluded for the same reason, and it is worth naming because
// it looks useful at a glance. Its classes are ballroom dance styles, and it was
// trained on nothing else, so it has no way to answer "none of these": every
// rock song in a list comes back as a Quickstep or a Viennese Waltz. That is the
// trance problem again, wearing a different label.

//! Helpers
// Three decimals is well past the point where these models are meaningful and
// keeps the exported spreadsheet readable.
function round(value: number): number {
    return Math.round(value * 1000) / 1000
}

//! Throttle
const limiter = createLimiter(MIN_GAP_MS, MAX_IN_FLIGHT)

//! Request
// A song without mood data is still a useful row, so every failure resolves to
// null instead of throwing. An answer of any kind, even a refusal, is not
// silence, so only a deadline or a dead connection returns undefined.
async function request<T>(url: string, signal?: AbortSignal): Promise<T | null | undefined> {
    try {
        return await limiter.run(
            async () => {
                // The run's own signal and this request's deadline both have to
                // be able to end the call, so they are combined into one.
                const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
                const response = await fetch(url, {
                    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
                    signal: signal ? AbortSignal.any([signal, deadline]) : deadline
                })
                return response.ok ? ((await response.json()) as T) : null
            },
            { signal }
        )
    } catch {
        return undefined
    }
}

//! Extraction
// Absent data has to look exactly like Deezer's missing BPM: null, never zero.
// Zero is a real value for every one of these fields, so filling a gap with it
// would quietly drag any average toward the floor.
function emptyFeatures(): Features {
    const empty = {} as Features
    for (const key of Object.keys(FEATURES) as MoodField[]) empty[key] = null
    for (const key of Object.keys(LABELS) as 'moodCluster'[]) empty[key] = null
    return empty
}

function extractFeatures(body: ArchiveResponse | null): Features {
    const highlevel = body && body.highlevel
    if (!highlevel) return emptyFeatures()

    const features = emptyFeatures()

    for (const [field, classifier] of Object.entries(LABELS)) {
        const entry = highlevel[classifier]
        if (entry && typeof entry.value === 'string') {
            features[field as 'moodCluster'] = MOOD_CLUSTERS[entry.value] || null
        }
    }

    for (const [field, [classifier, positive]] of Object.entries(FEATURES)) {
        const entry = highlevel[classifier]
        if (!entry) continue

        const all = entry.all
        if (all && typeof all[positive] === 'number') {
            features[field as MoodField] = round(all[positive])
            continue
        }

        // Older submissions occasionally omit `all`. The label still says which
        // class won, so the positive probability is recoverable from it.
        if (typeof entry.probability === 'number' && typeof entry.value === 'string') {
            features[field as MoodField] = round(
                entry.value === positive ? entry.probability : 1 - entry.probability
            )
        }
    }

    return features
}

//! Low Level Analysis
// The measured half of the archive, as opposed to the classified half above.
// Key is the single biggest musical fact the app was missing: it reported tempo
// but never what a song was in, and key distribution across a list is what
// anyone actually building a set wants to know.
function emptyAnalysis(): AudioAnalysis {
    return {
        archiveKey: null,
        keyStrength: null,
        archiveBpm: null,
        loudness: null,
        dynamicComplexity: null,
        beatsCount: null
    }
}

function extractAnalysis(body: ArchiveResponse | null): AudioAnalysis {
    if (!body) return emptyAnalysis()

    const tonal = body.tonal || {}
    const rhythm = body.rhythm || {}
    const lowlevel = body.lowlevel || {}

    const number = (value: unknown): number | null =>
        typeof value === 'number' && Number.isFinite(value) ? value : null
    const rawBpm = number(rhythm.bpm)
    const bpm = rawBpm === null ? null : Math.round(rawBpm * 10) / 10

    return {
        // "A minor" rather than the two fields it arrives in, because nobody
        // wants the key without its scale.
        archiveKey: tonal.key_key && tonal.key_scale ? `${tonal.key_key} ${tonal.key_scale}` : null,
        // How sure the estimate is. A weak key is common in percussive or
        // atonal music and worth being able to discount.
        keyStrength: number(tonal.key_strength) === null ? null : round(number(tonal.key_strength)!),
        // The archive ran its own tempo estimate, which fills the tracks Deezer
        // never analysed. Rounded, because it is reported to nine decimal
        // places and Deezer's own tempo carries one; zero or below is treated
        // as unanalysed for the same reason Deezer's zero is.
        archiveBpm: bpm !== null && bpm > 0 ? bpm : null,
        loudness: number(lowlevel.average_loudness),
        dynamicComplexity: number(lowlevel.dynamic_complexity),
        beatsCount: number(rhythm.beats_count)
    }
}

//! Public Lookup
// Keyed by MusicBrainz recording ID, many at a time. Picking the wrong recording
// is not a soft failure here: a remaster and its original are separate IDs, and
// the archive almost always holds only the original. Batches make it cheap to ask
// about every recording that shares a song's ISRC, so the caller does.
export type ArchiveEntry = Features & AudioAnalysis

type Bulk = Record<string, Record<string, ArchiveResponse> | undefined>

// Submissions are numbered per recording and the first is the one the single
// endpoints would have served.
const firstSubmission = (bulk: Bulk, id: string): ArchiveResponse | null => bulk[id]?.['0'] ?? null

function createClient() {
    let silent = 0

    // Ends the requests still waiting once the archive is given up on, so they do
    // not each sit out a deadline of their own.
    const gone = new AbortController()

    // Recordings the archive was asked about and never answered for, as opposed to
    // ones it does not hold.
    const unanswered = new Set<string>()

    async function ask(path: string, ids: string[], signal?: AbortSignal): Promise<Bulk> {
        const ends = signal ? AbortSignal.any([signal, gone.signal]) : gone.signal
        const body = ends.aborted ? undefined : await request<Bulk>(`${API_BASE}/${path}`, ends)
        if (body !== undefined) {
            silent = 0
            return body ?? {}
        }
        for (const id of ids) unanswered.add(id)
        silent += 1
        if (silent >= MAX_SILENT) gone.abort()
        return {}
    }

    // At most BATCH_SIZE recordings. Ones the archive has never seen are absent.
    async function load(ids: string[], signal?: AbortSignal): Promise<Map<string, ArchiveEntry>> {
        const highLevel = await ask(`high-level?recording_ids=${ids.join(';')}`, ids, signal)
        const held = ids.filter((id) => firstSubmission(highLevel, id))
        // The archive holds both halves of a recording or neither, so only the
        // ones that just answered are worth a second question.
        if (held.length === 0) return new Map()

        const lowLevel = await ask(
            `low-level?recording_ids=${held.join(';')}&features=${LOW_LEVEL_FIELDS}`,
            held,
            signal
        )
        return new Map(
            held.map((id) => [
                id,
                {
                    ...extractFeatures(firstSubmission(highLevel, id)),
                    ...extractAnalysis(firstSubmission(lowLevel, id))
                }
            ])
        )
    }

    return { load, unanswered: unanswered as ReadonlySet<string> }
}

//! Export
export {
    createClient,
    extractFeatures,
    emptyFeatures,
    extractAnalysis,
    emptyAnalysis,
    FEATURES,
    LABELS,
    BATCH_SIZE
}

// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type {
    AudioFeatures,
    AudioSource,
    Counts,
    DurationComparison,
    Enrichment,
    MatchedTrack,
    RowUpdate,
    SongRow
} from '../types.js'
import type { ArchiveEntry } from './acousticbrainz.js'

//! Import
import { createClient } from './deezer.js'
import * as musicbrainz from './musicbrainz.js'
import * as acousticbrainz from './acousticbrainz.js'
import * as listenbrainz from './listenbrainz.js'
import * as reccobeats from './reccobeats.js'
import { createBatcher } from './batcher.js'
import { toCamelotKey } from '../camelot.js'
import { describeFailure } from '../failure.js'

//! Duration Cross-check
// A studio original and a live take of the same song rarely agree within a few
// seconds. Deezer's duration and MusicBrainz's are both already in hand, so
// comparing them is the cheapest wrong-match detector there is: no request, no
// heuristic, just two independent sources disagreeing about the same recording.
const DURATION_TOLERANCE_MS = 5000

function compareDurations(deezerMs: unknown, mbMs: unknown): DurationComparison {
    if (typeof deezerMs !== 'number' || typeof mbMs !== 'number' || deezerMs <= 0 || mbMs <= 0) {
        return { durationGapMs: null, durationDisagrees: null }
    }

    const gap = Math.abs(deezerMs - mbMs)
    return { durationGapMs: gap, durationDisagrees: gap > DURATION_TOLERANCE_MS }
}

//! Blank Row
// A song Deezer cannot find still gets a row, so the output lines up with the
// input list and the user can see exactly which queries missed.
function blankRow(query: string): SongRow {
    return {
        query,
        found: false,
        title: null,
        author: null,
        album: null,
        releaseDate: [],
        deezerGenres: [],
        wikiGenres: [],
        artists: [],
        albumType: null,
        albumTotalTracks: null,
        releaseDatePrecision: null,
        durationMs: null,
        explicit: null,
        explicitLyrics: null,
        trackNumber: null,
        discNumber: null,
        isrc: null,
        bpm: null,
        popularity: null,
        gainDb: null,
        previewUrl: null,
        label: null,
        upc: null,
        deezerUrl: null,
        coverArt: null,
        originalReleaseDate: null,
        releaseType: null,
        releaseSecondaryTypes: [],
        genreWeights: [],
        tags: [],
        disambiguation: null,
        mbDurationMs: null,
        isVideo: null,
        mbArtists: [],
        credits: [],
        links: {},
        mbIsrcs: [],
        coverArtUrl: null,
        durationGapMs: null,
        durationDisagrees: null,
        listenCount: null,
        listenerCount: null,
        bpmSource: null,
        danceabilitySource: null,
        musicalKey: null,
        camelotKey: null,
        keySource: null,
        mbRecordingId: null,
        ...reccobeats.emptyAudioFeatures(),
        ...acousticbrainz.emptyAnalysis(),
        // How well Deezer's answer matched the query, so a shaky match is
        // visible as one rather than presented like any other row.
        matchScore: null,
        matchConfidence: null,
        incomplete: false,
        // Present on every row so the shape is uniform whether the song failed
        // or not, rather than appearing only on the rows that went wrong.
        error: null,
        ...acousticbrainz.emptyFeatures()
    }
}

//! Assembling A Row
// Answers arrive in whatever order the services give them, so a row is always
// rebuilt from everything known so far rather than patched. Which source wins is
// decided here and nowhere else, and cannot depend on who answered first.
interface Answers {
    track?: MatchedTrack
    features?: AudioFeatures
    enrichment?: Enrichment
    archive?: ArchiveEntry
    counts?: Counts
    incomplete?: boolean
}

// The first source holding a value, along with its name.
function firstOf<T>(...candidates: [AudioSource, T | null | undefined][]): {
    value: T | null
    source: AudioSource | null
} {
    for (const [source, value] of candidates) {
        if (value !== null && value !== undefined) return { value, source }
    }
    return { value: null, source: null }
}

function assembleRow(query: string, answers: Answers): SongRow {
    const { track, features, enrichment, archive, counts, incomplete = false } = answers
    if (!track) return blankRow(query)

    // Deezer's tempo first because it is measured from the very track in the
    // row. Danceability and key come from ReccoBeats first because it covers
    // nearly everything, and a column is only worth sorting when its values
    // share one scale. Every source is recorded rather than left to be guessed.
    const bpm = firstOf(
        ['deezer', track.bpm],
        ['reccobeats', features?.featuresBpm],
        ['acousticbrainz', archive?.archiveBpm]
    )
    const danceability = firstOf(
        ['reccobeats', features?.danceability],
        ['acousticbrainz', archive?.archiveDanceability]
    )
    const key = firstOf(['reccobeats', features?.featuresKey], ['acousticbrainz', archive?.archiveKey])

    return {
        ...blankRow(query),
        ...track,
        found: true,
        ...enrichment,
        ...features,
        ...archive,
        ...counts,
        ...compareDurations(track.durationMs, enrichment?.mbDurationMs),
        bpm: bpm.value,
        bpmSource: bpm.source,
        danceability: danceability.value,
        danceabilitySource: danceability.source,
        musicalKey: key.value,
        camelotKey: toCamelotKey(key.value),
        keySource: key.source,
        incomplete
    }
}

//! Session Memory
// Rows finished earlier in the session, so adding one song to a list and running
// it again costs one song. It lives in memory only and goes when the app closes,
// because what somebody listens to is theirs and has no business on disk.
export type SongMemory = Map<string, SongRow>

const MEMORY_LIMIT = 5000

const memoryKey = (query: string) => query.trim().toLowerCase()

function remember(memory: SongMemory, row: SongRow): void {
    if (row.incomplete || row.error || !row.found) return
    if (memory.size >= MEMORY_LIMIT) memory.delete(memory.keys().next().value!)
    memory.set(memoryKey(row.query), row)
}

//! Run
// How long an id waits for company before its batch is sent.
const FEATURES_DELAY_MS = 250
const ISRC_DELAY_MS = 3000
const RECORDING_DELAY_MS = 1000

// Updates are gathered this long before they are handed over, so a burst of
// answers costs the window one repaint rather than one each.
const EMIT_DELAY_MS = 50

interface RunOptions {
    onProgress?: (updates: RowUpdate[]) => void
    signal?: AbortSignal
    memory?: SongMemory
    // Ask again even for songs already remembered.
    fresh?: boolean
}

// Songs run side by side and each service paces itself, so the fast sources fill
// the whole list while MusicBrainz works through it at one request a second.
// Every change to a row is handed to onProgress, and one bad song never aborts
// the run.
//
// Returns a row per song in the order asked for. `signal` stops the run at once:
// whatever had arrived is kept and marked incomplete, and a song nothing was
// known about yet is null.
async function lookupSongs(
    songs: string[],
    { onProgress, signal, memory, fresh = false }: RunOptions = {}
): Promise<(SongRow | null)[]> {
    const rows: (SongRow | null)[] = songs.map(() => null)
    if (signal?.aborted) return rows

    // Ends every request this run has open, whether it was stopped from outside
    // or a dead connection made the rest pointless.
    const ending = new AbortController()
    const running = signal ? AbortSignal.any([signal, ending.signal]) : ending.signal

    //* Progress
    const pending = new Set<number>()
    const changed = new Set<number>()
    let emitTimer: ReturnType<typeof setTimeout> | null = null

    const emit = () => {
        if (emitTimer) clearTimeout(emitTimer)
        emitTimer = null
        const updates = [...changed].map((index) => ({
            index,
            row: rows[index]!,
            pending: pending.has(index)
        }))
        changed.clear()
        if (updates.length > 0) onProgress?.(updates)
    }

    const publish = (index: number, row: SongRow) => {
        rows[index] = row
        changed.add(index)
        emitTimer ??= setTimeout(emit, EMIT_DELAY_MS)
    }

    //* Services
    musicbrainz.startRun()
    const deezer = createClient()
    const archive = acousticbrainz.createClient()

    const features = createBatcher((isrcs) => reccobeats.audioFeatures(isrcs, running), {
        size: reccobeats.BATCH_SIZE,
        delayMs: FEATURES_DELAY_MS
    })
    const recordings = createBatcher((isrcs) => musicbrainz.resolveIsrcs(isrcs, running), {
        size: musicbrainz.ISRC_BATCH_SIZE,
        delayMs: ISRC_DELAY_MS
    })
    const analyses = createBatcher((ids) => archive.load(ids, running), {
        size: acousticbrainz.BATCH_SIZE,
        delayMs: RECORDING_DELAY_MS
    })
    const listens = createBatcher((ids) => listenbrainz.popularity(ids, running), {
        size: listenbrainz.BATCH_SIZE,
        delayMs: RECORDING_DELAY_MS
    })

    let searching = songs.length
    const searchDone = () => {
        searching -= 1
        if (searching > 0) return
        features.flush()
        recordings.flush()
    }

    //* A single song
    async function lookupSong(index: number, query: string): Promise<void> {
        const match = await deezer.find(query, { signal: running }).finally(searchDone)
        if (!match) return publish(index, blankRow(query))

        const answers: Answers = { track: match.track }
        const learn = (update: Answers) => {
            if (running.aborted) return
            Object.assign(answers, update)
            publish(index, assembleRow(query, answers))
        }
        // A source that failed leaves its fields blank and the row marked, so
        // the blanks can be told apart from songs the source does not hold.
        const giveUp = () => learn({ incomplete: true })

        learn({})

        async function fetchFeatures(isrc: string | null): Promise<void> {
            const found = isrc ? await features.load(isrc) : undefined
            if (found) learn({ features: found })
        }

        async function fetchRecording({ isrc, title, artists }: MatchedTrack): Promise<void> {
            const exact = isrc ? await recordings.load(isrc) : undefined
            const ids =
                exact ??
                [await musicbrainz.searchRecording(title, artists[0]?.name, running)].filter(
                    (id) => id !== null
                )
            const [id] = ids
            if (!id) return

            recordingIds = ids

            // All three are waited for whatever happens to the others, because an
            // answer arriving after the run has returned would have no row to go to.
            const parts = await Promise.allSettled([
                musicbrainz.lookupRecording(id, running).then((enrichment) => learn({ enrichment })),
                Promise.all(ids.map((candidate) => analyses.load(candidate))).then((entries) => {
                    const entry = entries.find(Boolean)
                    if (entry) learn({ archive: entry })
                }),
                listens.load(id).then((counts) => {
                    if (counts) learn({ counts })
                })
            ])
            const failed = parts.find((part) => part.status === 'rejected')
            if (failed) throw failed.reason
        }

        // The search hit nearly always carries the recording code. When it does
        // not, the other services wait for the track detail, which may.
        let recordingIds: string[] = []
        const completed = deezer.complete(match, { signal: running })
        const coded = match.track.isrc
            ? Promise.resolve(match.track)
            : completed.catch(() => match.track)
        const outcomes = await Promise.allSettled([
            completed.then((track) => learn({ track })),
            coded.then(({ isrc }) => fetchFeatures(isrc)),
            coded.then(fetchRecording)
        ])
        if (outcomes.some((outcome) => outcome.status === 'rejected')) giveUp()
        const isrc = answers.track?.isrc

        // A pressing ReccoBeats has never seen often has a sibling it has, and
        // MusicBrainz has just listed every code the recording was issued under.
        const others = (answers.enrichment?.mbIsrcs ?? []).filter((code) => code !== isrc)
        if (!answers.features && others.length > 0) {
            const known = await reccobeats
                .audioFeatures(others.slice(0, reccobeats.BATCH_SIZE), running)
                .catch(giveUp)
            const [found] = known?.values() ?? []
            if (found) learn({ features: found })
        }

        // The archive is unreachable so often that its silence alone does not make
        // a row incomplete. It does when the row lacks something the archive might
        // have had and nobody else did.
        const { musicalKey, danceability } = rows[index] ?? {}
        if (
            (musicalKey === null || danceability === null) &&
            recordingIds.some((id) => archive.unanswered.has(id))
        ) {
            giveUp()
        }
    }

    //* Every song
    let fatal: unknown = null

    const all = Promise.all(
        songs.map(async (query, index) => {
            const remembered = fresh ? undefined : memory?.get(memoryKey(query))
            if (remembered) {
                searchDone()
                return publish(index, { ...remembered, query })
            }

            pending.add(index)
            try {
                await lookupSong(index, query)
            } catch (err) {
                // An abort killed the request, so this is not a song that failed
                // on its own account and does not deserve a row saying so.
                if (running.aborted) return

                // A dead connection will fail every remaining song identically,
                // so stop rather than emit a wall of errors.
                if (err && typeof err === 'object' && 'kind' in err && err.kind === 'network') {
                    fatal = err
                    ending.abort()
                    return
                }

                // Through the same gate the run-level failure goes through. A
                // row's `error` is shown on screen and written to the export,
                // so an unexpected throw must not put its raw message in either.
                publish(index, { ...blankRow(query), error: describeFailure(err).message })
            }
            if (running.aborted) return

            pending.delete(index)
            const row = rows[index]
            if (!row) return
            publish(index, row)
            if (memory) remember(memory, row)
        })
    )

    const stopped = new Promise<void>((resolve) => {
        running.addEventListener('abort', () => resolve(), { once: true })
    })
    await Promise.race([all, stopped])

    // Rows caught halfway are worth keeping and exporting, but not worth passing
    // off as finished.
    for (const index of pending) {
        const row = rows[index]
        if (row) publish(index, { ...row, incomplete: true })
    }
    pending.clear()
    emit()

    if (fatal) throw fatal
    return rows
}

//! Export
export { lookupSongs, blankRow, assembleRow, compareDurations }

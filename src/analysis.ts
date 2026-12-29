// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { FeatureField, MoodField, Moods, SongRow } from './types.js'
import { relateKeys, tempoGap, toCamelotKey } from './camelot.js'

//! Constants
const TOP_GENRES = 10
const TOP_ARTISTS = 5
const TOP_KEYS = 5
const TOP_LABELS = 5
const TOP_VERSIONS = 5

// Kept independent of the network client so the renderer bundle contains
// only local analysis. A test asserts the two lists stay identical.
const MOOD_FIELDS: MoodField[] = [
    'archiveDanceability',
    'moodHappy',
    'moodSad',
    'moodAggressive',
    'moodRelaxed',
    'moodParty',
    'moodAcoustic',
    'moodElectronic',
    'instrumental',
    'timbreBright',
    'tonal'
]

//! Helpers

// Requires a four-digit year from 1000 onwards, so placeholder strings like
// "0000-00-00" or truncated dates like "20" or "-100" never bucket into
// nonsensical decades or skew reissue drift.
function yearOf(value: unknown): number | null {
    if (!value) return null
    const text = String(value)
    if (!/^\d{4}(?!\d)/.test(text)) return null
    const year = parseInt(text.slice(0, 4), 10)
    return year >= 1000 ? year : null
}

// Deezer serves whichever reissue it happens to carry, so its release date is
// often decades late. MusicBrainz's original date wins when we have it.
function effectiveYear(row: SongRow | null): number | null {
    if (!row) return null
    return yearOf(row.originalReleaseDate) ?? yearOf(row.releaseDate && row.releaseDate[0])
}

// Count occurrences into a Map, then hand back the busiest entries.
function tally(rows: SongRow[], pick: (row: SongRow) => (string | null)[]): Map<string, number> {
    const counts = new Map<string, number>()
    for (const row of rows) {
        for (const name of pick(row) || []) {
            if (!name) continue
            counts.set(name, (counts.get(name) || 0) + 1)
        }
    }
    return counts
}

function topOf(counts: Map<string, number>, limit: number) {
    return [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, limit)
        .map(([name, count]) => ({ name, count }))
}

// The true median, left unrounded. Rounding only the even-length branch made
// the return type depend on how many songs were in the list, which is fine
// until a caller forgets to round and gets a fraction from one list and a
// whole number from the next. Each caller rounds to its own unit instead.
function median(values: number[]): number | null {
    if (values.length === 0) return null
    const sorted = values.slice().sort((a, b) => a - b)
    const middle = Math.floor(sorted.length / 2)
    return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

function mean(values: number[], decimals: number): number | null {
    if (values.length === 0) return null
    const scale = 10 ** decimals
    return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * scale) / scale
}

const numbers = (values: unknown[]): number[] =>
    values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))

//! Transitions
// How well each song runs into the next one in the order they were listed. Only
// true neighbours count: when the song between two others has no key, those two
// are not next to each other and comparing them would invent a transition.
const DOUBLE_TIME_TOLERANCE = 6

const camelotOf = (row: SongRow) => row.camelotKey || toCamelotKey(row.musicalKey)

function transitions(rows: (SongRow | null)[]) {
    const harmonic = { same: 0, relative: 0, adjacent: 0, clash: 0 }
    const gaps: number[] = []
    let doubleTimeMatches = 0

    for (let index = 0; index + 1 < rows.length; index += 1) {
        const [current, next] = [rows[index], rows[index + 1]]
        if (!current?.found || !next?.found) continue

        const relation = relateKeys(camelotOf(current), camelotOf(next))
        if (relation) harmonic[relation] += 1

        if (current.bpm && next.bpm && current.bpm > 0 && next.bpm > 0) {
            const gap = tempoGap(current.bpm, next.bpm)
            gaps.push(gap)
            if (gap < Math.abs(current.bpm - next.bpm) && gap <= DOUBLE_TIME_TOLERANCE) {
                doubleTimeMatches += 1
            }
        }
    }

    const totalPairs = Math.max(0, rows.length - 1)
    const compatible = harmonic.same + harmonic.relative + harmonic.adjacent
    const middle = median(gaps)
    return {
        harmonicFlow: {
            totalPairs,
            pairsAnalysed: compatible + harmonic.clash,
            compatible,
            sameKey: harmonic.same,
            relative: harmonic.relative,
            adjacent: harmonic.adjacent,
            clash: harmonic.clash
        },
        tempoFlow: {
            totalPairs,
            pairsAnalysed: gaps.length,
            meanDeltaBpm: mean(gaps, 1),
            medianDeltaBpm: middle === null ? null : Math.round(middle * 10) / 10,
            maxDeltaBpm: gaps.length ? Math.round(Math.max(...gaps) * 10) / 10 : null,
            doubleTimeMatches
        }
    }
}

//! Mood In A Word
// Energy and positivity place a song in one of four corners, which is how people
// describe a mood. Songs near the middle of both are not forced into one.
const MOOD_MARGIN = 0.08

function moodWord(energy: unknown, valence: unknown): string | null {
    if (typeof energy !== 'number' || typeof valence !== 'number') return null
    if (Math.abs(energy - 0.5) < MOOD_MARGIN && Math.abs(valence - 0.5) < MOOD_MARGIN) return 'Even'
    if (energy >= 0.5) return valence >= 0.5 ? 'Upbeat' : 'Intense'
    return valence >= 0.5 ? 'Easygoing' : 'Somber'
}

//! Summary
// Every aggregate is derived from the rows already on screen, so this can be
// recomputed cheaply each time a new song streams in. A song with no row yet is
// null rather than left out, because it still separates its neighbours.
function summarise(rows: (SongRow | null)[] | null | undefined) {
    const places = Array.isArray(rows) ? rows : []
    const all = places.filter((row) => row !== null)
    const found = all.filter((row) => row.found)

    //* Decades
    const decades = new Map()
    for (const row of found) {
        const year = effectiveYear(row)
        if (year === null) continue
        const decade = Math.floor(year / 10) * 10
        decades.set(decade, (decades.get(decade) || 0) + 1)
    }

    //* Reissue drift
    // How often, and by how much, Deezer's date is later than the original.
    let driftCount = 0
    let driftTotal = 0
    for (const row of found) {
        const original = yearOf(row.originalReleaseDate)
        const served = yearOf(row.releaseDate && row.releaseDate[0])
        if (original === null || served === null || original >= served) continue
        driftCount += 1
        driftTotal += served - original
    }

    //* Genres
    // Frequency across the list, with MusicBrainz vote weight as the tiebreak
    // so two genres appearing on the same number of songs rank sensibly.
    const genreCounts = tally(found, (row) => row.wikiGenres)
    const genreWeight = new Map()
    for (const row of found) {
        for (const genre of row.genreWeights || []) {
            genreWeight.set(genre.name, (genreWeight.get(genre.name) || 0) + (genre.count || 0))
        }
    }
    const topGenres = [...genreCounts.entries()]
        .sort(
            (a, b) =>
                b[1] - a[1] ||
                (genreWeight.get(b[0]) || 0) - (genreWeight.get(a[0]) || 0) ||
                a[0].localeCompare(b[0])
        )
        .slice(0, TOP_GENRES)
        .map(([name, count]) => ({ name, count }))

    //* Duration
    const durations = found
        .map((row) => row.durationMs)
        .filter((value): value is number => typeof value === 'number' && value > 0)
    const meanDurationMs = durations.length
        ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length)
        : null

    //* BPM
    // Deezer has not analysed every track, so the aggregate covers only the
    // ones it has. bpmMissing is reported alongside so an average drawn from
    // three of twenty songs is never mistaken for the whole list.
    const tempos = found
        .map((row) => row.bpm)
        .filter((value): value is number => typeof value === 'number' && value > 0)
    const meanBpm = tempos.length
        ? Math.round(tempos.reduce((sum, value) => sum + value, 0) / tempos.length)
        : null

    //* Mood
    // AcousticBrainz stopped taking submissions in 2022, so it holds well
    // under half of a typical list. Each mean covers only the songs it
    // actually has, and audioMissing is reported for the same reason
    // bpmMissing is: an average drawn from a third of the list must never
    // read as a verdict on all of it.
    const moods = {} as Moods
    for (const field of MOOD_FIELDS) {
        const values = found.map((row) => row[field]).filter((value) => typeof value === 'number')
        moods[field] = values.length
            ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 1000) / 1000
            : null
    }

    // One field standing in for the row as a whole: the archive returns
    // every classifier together or none at all.
    const analysed = found.filter((row) => typeof row.archiveDanceability === 'number')

    //* Audio features
    // Each mean carries how many songs it covers, for the same reason.
    const feature = (field: FeatureField) => {
        const values = numbers(found.map((row) => row[field]))
        return { mean: mean(values, 3), measured: values.length }
    }

    //* Explicit
    const rated = found.filter((row) => typeof row.explicit === 'boolean')
    const explicitCount = rated.filter((row) => row.explicit).length

    //* Release types
    const releaseTypes = new Map()
    for (const row of found) {
        const type = row.releaseType || row.albumType
        if (!type) continue
        const label = type.charAt(0).toUpperCase() + type.slice(1)
        releaseTypes.set(label, (releaseTypes.get(label) || 0) + 1)
    }

    //* Artists
    const artistCounts = tally(found, (row) => (row.artists || []).map((artist) => artist.name))

    // Deezer marks a guest credit Featured, which the app used to discard,
    // so a list of collaborations read exactly like a list of solo tracks.
    const featured = found.filter((row) =>
        (row.artists || []).some((artist) => artist.role && artist.role !== 'Main')
    ).length

    //* Keys
    // Not every song has a key, so the count of the ones that do travels with it.
    const keyCounts = tally(found, (row) => (row.musicalKey ? [row.musicalKey] : []))

    //* Labels
    const labelCounts = tally(found, (row) => (row.label ? [row.label] : []))

    //* Loudness
    // ReplayGain is negative and a larger negative means a louder master, so
    // the mean reads directly as how hard this list was mastered.
    const gains = found.map((row) => row.gainDb).filter((value) => typeof value === 'number')

    //* Popularity
    const listens = found.map((row) => row.listenCount).filter((value) => typeof value === 'number')

    //* Versions
    // How much of the list is the actual studio recording, as opposed to a
    // live take, a remix or an edit standing in for one.
    const versioned = found.filter((row) => row.disambiguation)

    //* Suspected mismatches
    // Deezer and MusicBrainz disagreeing about the length of what should be
    // the same recording. Costs nothing to compute and points at the rows
    // worth checking by hand.
    const mismatched = found.filter((row) => row.durationDisagrees === true).length

    return {
        total: all.length,
        found: found.length,
        missed: all.length - found.length,
        decades: [...decades.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([decade, count]) => ({ decade, count })),
        reissueDrift: {
            count: driftCount,
            averageYears: driftCount ? Math.round((driftTotal / driftCount) * 10) / 10 : 0
        },
        topGenres,
        meanDurationMs,
        medianDurationMs: durations.length ? Math.round(median(durations)!) : null,
        meanBpm,
        // Deezer reports a fractional tempo; whole numbers read better and
        // the tenths carry no meaning to someone scanning a summary.
        medianBpm: tempos.length ? Math.round(median(tempos)!) : null,
        bpmMissing: found.length - tempos.length,
        energy: feature('energy'),
        danceability: feature('danceability'),
        valence: feature('valence'),
        moods,
        audioAnalysed: analysed.length,
        audioMissing: found.length - analysed.length,
        explicit: {
            count: explicitCount,
            ratio: rated.length ? explicitCount / rated.length : 0
        },
        releaseTypes: topOf(releaseTypes, releaseTypes.size),
        artists: {
            distinct: artistCounts.size,
            top: topOf(artistCounts, TOP_ARTISTS),
            featured
        },
        keys: {
            top: topOf(keyCounts, TOP_KEYS),
            analysed: keyCounts.size ? [...keyCounts.values()].reduce((a, b) => a + b, 0) : 0
        },
        labels: {
            distinct: labelCounts.size,
            top: topOf(labelCounts, TOP_LABELS)
        },
        loudness: {
            meanGainDb: gains.length
                ? Math.round((gains.reduce((sum, value) => sum + value, 0) / gains.length) * 10) / 10
                : null,
            measured: gains.length
        },
        popularity: {
            medianListens: listens.length ? Math.round(median(listens)!) : null,
            measured: listens.length
        },
        versions: {
            count: versioned.length,
            top: topOf(
                tally(versioned, (row) => [row.disambiguation]),
                TOP_VERSIONS
            )
        },
        mismatched,
        ...transitions(places)
    }
}

//! Formatting
function formatDuration(ms: unknown): string {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '?'
    const totalSeconds = Math.round(ms / 1000)
    const minutes = Math.floor(totalSeconds / 60)
    const seconds = totalSeconds % 60
    return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export { summarise, moodWord, formatDuration, effectiveYear, yearOf, MOOD_FIELDS }

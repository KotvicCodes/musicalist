// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import test from 'node:test'
import assert from 'node:assert/strict'

import {
    moodWord,
    summarise,
    formatDuration,
    effectiveYear,
    yearOf,
    MOOD_FIELDS
} from '../src/analysis.js'
import { FEATURES } from '../src/api/acousticbrainz.js'
import { blankRow } from '../src/api/lookup.js'
import { songRow } from './helpers.js'

//! Counts
test('counts found and missed songs', () => {
    const summary = summarise([songRow(), songRow({ found: false, query: 'Nope' }), songRow()])

    assert.equal(summary.total, 3)
    assert.equal(summary.found, 2)
    assert.equal(summary.missed, 1)
})

test('handles an empty list without dividing by zero', () => {
    const summary = summarise([])

    assert.equal(summary.total, 0)
    assert.equal(summary.found, 0)
    assert.deepEqual(summary.decades, [])
    assert.deepEqual(summary.topGenres, [])
    assert.equal(summary.meanDurationMs, null)
    assert.equal(summary.medianDurationMs, null)
    assert.equal(summary.meanBpm, null)
    assert.equal(summary.medianBpm, null)
    assert.equal(summary.bpmMissing, 0)
    assert.equal(summary.explicit.ratio, 0)
    assert.equal(summary.reissueDrift.averageYears, 0)
    assert.equal(summary.artists.distinct, 0)
})

test('handles a list where nothing was found', () => {
    const summary = summarise([songRow({ found: false }), songRow({ found: false })])

    assert.equal(summary.missed, 2)
    assert.deepEqual(summary.topGenres, [])
    assert.equal(summary.meanDurationMs, null)
})

test('ignores non-array input', () => {
    assert.equal(summarise(undefined).total, 0)
    assert.equal(summarise(null).total, 0)
})

//! Dates
test('buckets by decade using the original release date', () => {
    const summary = summarise([
        songRow({ originalReleaseDate: '1975-11-21' }),
        songRow({ originalReleaseDate: '1979-01-01' }),
        songRow({ originalReleaseDate: '1991-09-24' })
    ])

    assert.deepEqual(summary.decades, [
        { decade: 1970, count: 2 },
        { decade: 1990, count: 1 }
    ])
})

test('falls back to the Deezer date when MusicBrainz has none', () => {
    assert.equal(
        effectiveYear(songRow({ originalReleaseDate: null, releaseDate: ['1984-01-01'] })),
        1984
    )
    assert.equal(effectiveYear(songRow({ originalReleaseDate: null, releaseDate: [] })), null)
})

test('measures how far Deezer dates drift from the original', () => {
    const summary = summarise([
        // 2011 reissue of a 1975 song: 36 years late
        songRow({ originalReleaseDate: '1975-11-21', releaseDate: ['2011-01-01'] }),
        // 1994 reissue of a 1990 song: 4 years late
        songRow({ originalReleaseDate: '1990-01-01', releaseDate: ['1994-01-01'] }),
        // agrees, so it does not count as drift
        songRow({ originalReleaseDate: '2020-01-01', releaseDate: ['2020-01-01'] })
    ])

    assert.equal(summary.reissueDrift.count, 2)
    assert.equal(summary.reissueDrift.averageYears, 20)
})

test('does not count a Deezer date that predates the original', () => {
    const summary = summarise([
        songRow({ originalReleaseDate: '2011-01-01', releaseDate: ['1975-01-01'] })
    ])
    assert.equal(summary.reissueDrift.count, 0)
})

test('rejects malformed or placeholder release years', () => {
    assert.equal(yearOf('0000-00-00'), null)
    assert.equal(yearOf('20'), null)
    assert.equal(yearOf('-100'), null)
    assert.equal(yearOf('0999-01-01'), null)
    assert.equal(
        effectiveYear(songRow({ originalReleaseDate: '0000-00-00', releaseDate: ['1984-01-01'] })),
        1984
    )
    assert.equal(effectiveYear(songRow({ originalReleaseDate: '20', releaseDate: ['-100'] })), null)

    const summary = summarise([
        songRow({ originalReleaseDate: '0000-00-00', releaseDate: [] }),
        songRow({ originalReleaseDate: '20', releaseDate: ['2011-01-01'] }),
        songRow({ originalReleaseDate: '-100', releaseDate: ['2011-01-01'] })
    ])

    assert.deepEqual(summary.decades, [{ decade: 2010, count: 2 }])
    assert.equal(summary.reissueDrift.count, 0)
})

//! Genres
test('ranks genres by how many songs carry them', () => {
    const summary = summarise([
        songRow({ wikiGenres: ['rock', 'hard rock'] }),
        songRow({ wikiGenres: ['rock', 'pop'] }),
        songRow({ wikiGenres: ['rock'] })
    ])

    assert.deepEqual(summary.topGenres[0], { name: 'rock', count: 3 })
    assert.equal(summary.topGenres.length, 3)
})

test('breaks a genre tie on MusicBrainz vote weight', () => {
    const summary = summarise([
        songRow({
            wikiGenres: ['hard rock', 'pop'],
            genreWeights: [
                { name: 'hard rock', count: 40 },
                { name: 'pop', count: 1 }
            ]
        })
    ])

    assert.equal(summary.topGenres[0].name, 'hard rock')
})

//! Duration
test('reports mean and median duration', () => {
    const summary = summarise([
        songRow({ durationMs: 100_000 }),
        songRow({ durationMs: 200_000 }),
        songRow({ durationMs: 900_000 })
    ])

    assert.equal(summary.meanDurationMs, 400_000)
    assert.equal(summary.medianDurationMs, 200_000)
})

test('averages the middle pair for an even count', () => {
    const summary = summarise([songRow({ durationMs: 100_000 }), songRow({ durationMs: 200_000 })])
    assert.equal(summary.medianDurationMs, 150_000)
})

test('reports a whole number of milliseconds whatever the list length', () => {
    // An even count averages two middles and can land on a half. The rounding
    // has to be the same on both branches, or the field's type depends on how
    // many songs happen to be in the list.
    const even = summarise([songRow({ durationMs: 100_001 }), songRow({ durationMs: 200_000 })])
    const odd = summarise([
        songRow({ durationMs: 100_001 }),
        songRow({ durationMs: 200_000 }),
        songRow({ durationMs: 300_000 })
    ])

    assert.ok(Number.isInteger(even.medianDurationMs))
    assert.ok(Number.isInteger(odd.medianDurationMs))
    assert.equal(even.medianDurationMs, 150_001)
    assert.equal(odd.medianDurationMs, 200_000)
})

test('formats durations as minutes and seconds', () => {
    assert.equal(formatDuration(354_320), '5:54')
    assert.equal(formatDuration(61_000), '1:01')
    assert.equal(formatDuration(0), '?')
    assert.equal(formatDuration(null), '?')
    assert.equal(formatDuration('oops'), '?')
})

//! BPM
test('reports mean and median BPM as whole numbers', () => {
    const summary = summarise([
        songRow({ bpm: 100.4 }),
        songRow({ bpm: 120.1 }),
        songRow({ bpm: 140.9 })
    ])

    assert.equal(summary.meanBpm, 120)
    assert.equal(summary.medianBpm, 120)
    assert.equal(summary.bpmMissing, 0)
})

test('averages only the songs Deezer analysed, and says how many it skipped', () => {
    const summary = summarise([
        songRow({ bpm: 100 }),
        songRow({ bpm: 200 }),
        songRow({ bpm: null }),
        songRow({ bpm: null })
    ])

    assert.equal(summary.meanBpm, 150)
    assert.equal(summary.bpmMissing, 2)
})

test('reports no BPM at all when nothing was analysed', () => {
    const summary = summarise([songRow({ bpm: null }), songRow({ bpm: null })])

    assert.equal(summary.meanBpm, null)
    assert.equal(summary.medianBpm, null)
    assert.equal(summary.bpmMissing, 2)
})

test('treats a zero BPM as unanalysed rather than dragging the average down', () => {
    const summary = summarise([songRow({ bpm: 0 }), songRow({ bpm: 120 })])

    assert.equal(summary.meanBpm, 120)
    assert.equal(summary.bpmMissing, 1)
})

test('does not count missing BPM on songs that were never found', () => {
    const summary = summarise([songRow({ bpm: 120 }), songRow({ found: false, bpm: null })])

    assert.equal(summary.meanBpm, 120)
    assert.equal(summary.bpmMissing, 0)
})

//! Explicit
test('reports the explicit ratio over rated songs only', () => {
    const summary = summarise([
        songRow({ explicit: true }),
        songRow({ explicit: false }),
        songRow({ explicit: null })
    ])

    assert.equal(summary.explicit.count, 1)
    assert.equal(summary.explicit.ratio, 0.5)
})

//! Release Types
test('mixes release types, preferring MusicBrainz typing', () => {
    const summary = summarise([
        songRow({ releaseType: 'Album' }),
        songRow({ releaseType: 'Single' }),
        songRow({ releaseType: 'Album' }),
        // no MusicBrainz type, so the Deezer album type stands in
        songRow({ releaseType: null, albumType: 'compilation' })
    ])

    assert.deepEqual(summary.releaseTypes[0], { name: 'Album', count: 2 })
    assert.ok(summary.releaseTypes.some((type) => type.name === 'Compilation'))
})

//! Artists
test('counts distinct artists and the most frequent one', () => {
    const summary = summarise([
        songRow({ artists: [{ name: 'Queen' }] }),
        songRow({ artists: [{ name: 'Queen' }, { name: 'David Bowie' }] }),
        songRow({ artists: [{ name: 'Nirvana' }] })
    ])

    assert.equal(summary.artists.distinct, 3)
    assert.deepEqual(summary.artists.top[0], { name: 'Queen', count: 2 })
})

//! Mood
test('averages each mood over only the songs the archive covers', () => {
    const summary = summarise([
        songRow({ archiveDanceability: 0.8, moodHappy: 0.9 }),
        songRow({ archiveDanceability: 0.4, moodHappy: 0.3 }),
        songRow({ archiveDanceability: null, moodHappy: null })
    ])

    assert.equal(summary.moods.archiveDanceability, 0.6)
    assert.equal(summary.moods.moodHappy, 0.6)
    assert.equal(summary.audioAnalysed, 2)
    assert.equal(summary.audioMissing, 1)
})

test('reports null rather than zero when nothing was analysed', () => {
    // Zero would read as "every song scored zero danceability" instead of
    // "no song had data", which is the same trap bpmMissing exists to avoid.
    const summary = summarise([songRow({ archiveDanceability: null, moodHappy: null })])

    assert.equal(summary.moods.archiveDanceability, null)
    assert.equal(summary.moods.moodHappy, null)
    assert.equal(summary.audioAnalysed, 0)
    assert.equal(summary.audioMissing, 1)
})

test('does not count songs Deezer never found as missing analysis', () => {
    const summary = summarise([songRow({ archiveDanceability: 0.5 }), blankRow('Nonsense')])

    assert.equal(summary.audioAnalysed, 1)
    assert.equal(summary.audioMissing, 0)
})

test('keeps the mood field list in step with the AcousticBrainz client', () => {
    // The page's bundle leaves the network clients out, so the list is written
    // twice. This is what stops the two drifting apart.
    assert.deepEqual(MOOD_FIELDS.slice().sort(), Object.keys(FEATURES).sort())
})

//! Audio Features
test('averages energy over the songs that have one, and says how many', () => {
    const summary = summarise([
        songRow({ energy: 0.9 }),
        songRow({ energy: 0.5 }),
        songRow({ energy: null }),
        blankRow('Nonsense')
    ])

    assert.deepEqual(summary.energy, { mean: 0.7, measured: 2 })
    assert.deepEqual(summary.valence, { mean: null, measured: 0 })
})

test('puts a mood into one word', () => {
    assert.equal(moodWord(0.9, 0.9), 'Upbeat')
    assert.equal(moodWord(0.9, 0.1), 'Intense')
    assert.equal(moodWord(0.1, 0.9), 'Easygoing')
    assert.equal(moodWord(0.1, 0.1), 'Somber')
    assert.equal(moodWord(0.5, 0.52), 'Even')
    assert.equal(moodWord(0.5, null), null)
})

//! Transitions
const inKey = (camelotKey: string | null, bpm: number | null) =>
    songRow({ camelotKey, musicalKey: null, bpm })

test('counts how neighbouring songs run into each other', () => {
    const { harmonicFlow, tempoFlow } = summarise([
        inKey('8A', 120),
        inKey('8A', 122),
        inKey('8B', 61),
        inKey('9B', 64),
        inKey('2A', 100)
    ])

    assert.deepEqual(harmonicFlow, {
        totalPairs: 4,
        pairsAnalysed: 4,
        compatible: 3,
        sameKey: 1,
        relative: 1,
        adjacent: 1,
        clash: 1
    })
    // 122 into 61 is the same pulse at half the speed
    assert.equal(tempoFlow.doubleTimeMatches, 1)
    assert.equal(tempoFlow.maxDeltaBpm, 14)
    assert.equal(tempoFlow.medianDeltaBpm, 2.5)
})

test('never treats two songs as neighbours across a gap', () => {
    for (const between of [inKey(null, null), blankRow('Missing')]) {
        const summary = summarise([inKey('8A', 120), between, inKey('8A', 120)])

        assert.equal(summary.harmonicFlow.totalPairs, 2)
        assert.equal(summary.harmonicFlow.pairsAnalysed, 0)
        assert.equal(summary.tempoFlow.pairsAnalysed, 0)
        assert.equal(summary.tempoFlow.meanDeltaBpm, null)
    }
})

test('a song with no row yet still separates its neighbours', () => {
    const summary = summarise([songRow({ bpm: 120 }), null, songRow({ bpm: 120 })])

    assert.equal(summary.total, 2)
    assert.equal(summary.tempoFlow.pairsAnalysed, 0)
})

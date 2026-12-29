// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import test from 'node:test'
import assert from 'node:assert/strict'

import type { SongRow } from '../src/types.js'
import { songDetail, summaryCells } from '../src/song-card.js'
import { summarise } from '../src/analysis.js'
import { songRow } from './helpers.js'

//! Helpers
const cells = (rows: SongRow[]) => summaryCells(summarise(rows)).join('')

//! Escaping
// This is the whole reason these functions are worth testing. MusicBrainz
// genres and tags are community editable and land here as HTML, and index.html
// describes its CSP as the backstop for the day one of them is not escaped.
test('escapes a title that carries markup', () => {
    const html = songDetail(songRow({ title: '<img src=x onerror=alert(1)>' }))

    assert.ok(!html.includes('<img'))
    assert.ok(html.includes('&lt;img'))
})

test('escapes a community-editable tag and genre', () => {
    const html = songDetail(
        songRow({ tags: ['<script>alert(1)</script>'], wikiGenres: ['"><script>x</script>'] })
    )

    assert.ok(!html.includes('<script>'))
    assert.ok(html.includes('&lt;script&gt;'))
})

test('escapes a production credit and a label', () => {
    const html = songDetail(
        songRow({
            credits: [{ name: '<b>Roy</b>', role: 'producer' }],
            label: '<i>EMI</i>'
        })
    )

    assert.ok(!html.includes('<b>'))
    assert.ok(!html.includes('<i>'))
})

test('escapes the query echoed back on a missed song', () => {
    const html = songDetail({ query: '<script>alert(1)</script>', found: false })

    assert.ok(!html.includes('<script>'))
})

test('escapes a MusicBrainz disambiguation note', () => {
    const html = songDetail(songRow({ disambiguation: '<svg onload=alert(1)>' }))

    assert.ok(!html.includes('<svg'))
})

test('escapes labels and values in the summary', () => {
    const html = cells([songRow({ label: '<script>alert(1)</script>', wikiGenres: ['<b>rock</b>'] })])

    assert.ok(!html.includes('<script>'))
    assert.ok(!html.includes('<b>rock'))
})

//! Missed Songs
test('a missed song says so instead of showing empty fields', () => {
    const html = songDetail({ query: 'asdkjhaskdjh', found: false })

    assert.ok(html.includes('asdkjhaskdjh'))
    assert.ok(!html.includes('<dl'))
    assert.ok(html.includes('Not found on Deezer'))
})

test('a failed song shows why it failed', () => {
    const html = songDetail({ query: 'One', found: false, error: 'Deezer did not answer in time.' })

    assert.ok(html.includes('Deezer did not answer in time.'))
})

//! Gaps
test('leaves out what the sources had nothing for', () => {
    const html = songDetail(
        songRow({ bpm: null, listenCount: null, popularity: null, credits: [], label: null })
    )

    for (const label of ['BPM', 'Key', 'Energy', 'Reach', 'Credits', 'Label']) {
        assert.ok(!html.includes(`<dt>${label}</dt>`), label)
    }
    assert.ok(!html.includes('null'))
    assert.ok(!html.includes('undefined'))
    assert.ok(!html.includes('NaN'))
})

test('never hides a zero as if it were missing data', () => {
    // 0 is a real gain, a real danceability and a real listen count
    const html = songDetail(songRow({ gainDb: 0, danceability: 0, listenCount: 0 }))

    assert.ok(html.includes('0 dB'))
    assert.match(html, /Danceability<\/dt><dd><span class="level"><meter[^>]*value="0"/)
    assert.ok(html.includes('0 listens'))
})

//! Fields
test('shows tempo, key and the audio features', () => {
    const html = songDetail(
        songRow({ bpm: 143.9, musicalKey: 'A minor', camelotKey: '8A', energy: 0.73, valence: 0.33 })
    )

    assert.ok(html.includes('<dt>BPM</dt><dd>144'))
    assert.ok(html.includes('8A'))
    assert.ok(html.includes('A minor'))
    assert.ok(html.includes('value="73"'))
    assert.ok(html.includes('Intense'))
})

test('names the source of a figure that several could have supplied', () => {
    const html = songDetail(songRow({ bpmSource: 'acousticbrainz', keySource: 'reccobeats' }))

    assert.ok(html.includes('BPM from AcousticBrainz'))
    assert.ok(html.includes('key from ReccoBeats'))
})

test('shows both popularity signals without conflating them', () => {
    const html = songDetail(songRow({ listenCount: 91_204, popularity: 892_145 }))

    assert.ok(html.includes('ListenBrainz'))
    assert.ok(html.includes('Deezer rank'))
})

test('shows the version note and the length MusicBrainz disagrees with', () => {
    const html = songDetail(
        songRow({ disambiguation: 'live', durationDisagrees: true, mbDurationMs: 412_000 })
    )

    assert.ok(html.includes('live'))
    assert.ok(html.includes('6:52'))
})

test('flags a loose match and leaves a confident one alone', () => {
    const loose = songDetail(songRow({ matchConfidence: 'low', query: 'Bohemain Rhapsody' }))
    const confident = songDetail(songRow({ matchConfidence: 'high' }))

    assert.ok(loose.includes('loose match'))
    assert.ok(!confident.includes('loose match'))
})

test('says a source gave up only once the run is over', () => {
    const row = songRow({ incomplete: true })

    assert.ok(songDetail(row).includes('did not answer'))
    assert.ok(!songDetail(row, { pending: true }).includes('did not answer'))
})

test('links only to sites the app is willing to open', () => {
    const html = songDetail(
        songRow({
            links: { wikidata: 'https://www.wikidata.org/wiki/Q1', discogs: 'https://example.com/x' }
        })
    )

    assert.ok(html.includes('https://www.wikidata.org/wiki/Q1'))
    assert.ok(html.includes('https://musicbrainz.org/recording/'))
    assert.ok(!html.includes('example.com'))
})

test('offers the search again with the original words, safely quoted', () => {
    const html = songDetail({ query: '"><img src=x>', found: false })

    assert.ok(html.includes('value="&quot;&gt;&lt;img src=x&gt;"'))
    assert.ok(songDetail(songRow(), { busy: true }).includes('data-action="retry" disabled'))
})

//! Summary
test('reports the new dimensions once there is data for them', () => {
    const html = cells([
        songRow({ musicalKey: 'A minor', gainDb: -8.2, listenCount: 91_204, label: 'EMI' }),
        songRow({ query: 'Two', musicalKey: 'A minor', gainDb: -7.4, listenCount: 400, label: 'EMI' })
    ])

    assert.ok(html.includes('Common key'))
    assert.ok(html.includes('A minor (8A)'))
    assert.ok(html.includes('Keys that flow'))
    assert.ok(html.includes('Master loudness'))
    assert.ok(html.includes('Median listens'))
    assert.ok(html.includes('Top label'))
})

test('leaves out a cell the list has no data for', () => {
    const html = cells([songRow({ musicalKey: null, gainDb: null, listenCount: null, label: null })])

    assert.ok(!html.includes('Common key'))
    assert.ok(!html.includes('Master loudness'))
    assert.ok(!html.includes('Median listens'))
    assert.ok(!html.includes('Top label'))
})

test('counts the songs that are not the original recording', () => {
    const html = cells([songRow({ disambiguation: 'live' }), songRow({ query: 'Two' })])

    assert.ok(html.includes('Not the original'))
    assert.ok(html.includes('1 song'))
})

test('counts the rows the two catalogues disagree about', () => {
    const html = cells([songRow({ durationDisagrees: true }), songRow({ query: 'Two' })])

    assert.ok(html.includes('Worth checking'))
})

test('counts collaborations from the credited role', () => {
    const html = cells([
        songRow({
            artists: [
                { name: 'Queen', role: 'Main' },
                { name: 'David Bowie', role: 'Featured' }
            ]
        })
    ])

    assert.ok(html.includes('Collaborations'))
})

test('an empty list yields the song count and nothing else', () => {
    const empty = summaryCells(summarise([]))

    assert.equal(empty.length, 1)
    assert.ok(empty[0].includes('Songs'))
})

test('a song the run never reached is not called missing', () => {
    const waiting = { query: 'One', found: false }

    assert.ok(songDetail(waiting, { searched: false, pending: true }).includes('Searching.'))
    const stopped = songDetail(waiting, { searched: false })
    assert.ok(stopped.includes('before it got to this song'))
    assert.ok(stopped.includes('retryInputQ'))
    assert.ok(!stopped.includes('Not found'))
})

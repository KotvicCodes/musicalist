// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import test from 'node:test'
import assert from 'node:assert/strict'

import { binValues, decadeBins, histogram, keyWheel } from '../src/charts.js'
import { coverRequest, coverSource, loadCover } from '../src/cover.js'
import { blankRow } from '../src/api/lookup.js'
import { nextSort, rowCells, sortRows, type ColumnId, type Sort } from '../src/table.js'
import { response, songRow, stubFetch } from './helpers.js'

//! Sorting
const titles = (rows: ReturnType<typeof songRow>[], sort: Sort | null) =>
    sortRows(rows, sort).map((row) => row.title)

test('sorts by a figure and keeps songs without one at the end, both ways', () => {
    const rows = [
        songRow({ title: 'none', bpm: null }),
        songRow({ title: 'fast', bpm: 170 }),
        songRow({ title: 'slow', bpm: 70 })
    ]

    assert.deepEqual(titles(rows, { column: 'bpm', direction: 'ascending' }), ['slow', 'fast', 'none'])
    assert.deepEqual(titles(rows, { column: 'bpm', direction: 'descending' }), ['fast', 'slow', 'none'])
    assert.deepEqual(titles(rows, null), ['none', 'fast', 'slow'])
})

test('sorts keys around the wheel rather than alphabetically', () => {
    const rows = ['10A', '2B', '2A', '1B'].map((camelotKey) =>
        songRow({ title: camelotKey, camelotKey })
    )

    assert.deepEqual(titles(rows, { column: 'key', direction: 'ascending' }), ['1B', '2A', '2B', '10A'])
})

test('sorts titles without minding case or accents', () => {
    const rows = ['banana', 'Élan', 'Apple', 'echo'].map((title) => songRow({ title }))

    assert.deepEqual(titles(rows, { column: 'title', direction: 'ascending' }), [
        'Apple',
        'banana',
        'echo',
        'Élan'
    ])
})

test('a heading goes to its useful end, the other end, then back to list order', () => {
    const steps = (column: ColumnId) => {
        const first = nextSort(null, column)
        const second = nextSort(first, column)
        return [first?.direction, second?.direction, nextSort(second, column)]
    }

    assert.deepEqual(steps('energy'), ['descending', 'ascending', null])
    assert.deepEqual(steps('bpm'), ['ascending', 'descending', null])
    assert.equal(nextSort({ column: 'bpm', direction: 'descending' }, 'energy')?.column, 'energy')
})

//! Rows
test('escapes everything a row shows', () => {
    const evil = '<img src=x onerror=alert(1)>'
    const found = rowCells(songRow({ title: evil, author: evil, wikiGenres: [evil] }), false)
    const missed = rowCells({ ...blankRow(evil), error: evil }, false)

    assert.ok(!found.includes('<img src=x'))
    assert.ok(!missed.includes('<img src=x'))
})

test('tells what is still coming from what does not exist', () => {
    const row = songRow({ bpm: null })

    assert.ok(rowCells(row, true).includes('gap--pending'))
    assert.ok(!rowCells(row, false).includes('gap--pending'))
    assert.ok(rowCells(row, false).includes('No source has this'))
})

test('every row has the same number of cells', () => {
    const cells = (html: string) => html.match(/<td/g)?.length

    assert.equal(cells(rowCells(songRow(), false)), 9)
    assert.equal(cells(rowCells(blankRow('Missing'), false)), 9)
})

//! Charts
test('counts each value into its step, with the ends taking the overflow', () => {
    const bins = binValues(
        [59, 60, 69.9, 70, 500, null, NaN],
        { from: 60, to: 80, step: 10 },
        (from) => `${from}`
    )

    assert.deepEqual(bins, [
        { label: '60', count: 3 },
        { label: '70', count: 2 }
    ])
})

test('gives every decade in between a place, and one stray date does not crowd the rest', () => {
    const year = (date: string) => songRow({ originalReleaseDate: date })

    assert.deepEqual(
        decadeBins([year('1975'), year('1994')]).map((bin) => `${bin.label}${bin.count}`),
        ['1940s0', '1950s0', '1960s0', '1970s1', '1980s0', '1990s1']
    )
    assert.equal(decadeBins([year('1001'), year('2020')]).length, 12)
    assert.deepEqual(decadeBins([]), [])
})

test('draws empty charts without a stray NaN', () => {
    assert.ok(!histogram([{ label: '', count: 0 }], 'x').includes('NaN'))
    assert.ok(!keyWheel([]).includes('NaN'))
    assert.ok(keyWheel([songRow({ camelotKey: '8A' })]).includes('data-key="8A"'))
})

//! Artwork
const HASH = 'fd00ebd6d30d7253f813dba3bb1c66a9'

test('turns artwork into a request only the app understands, and back', () => {
    const art = `https://cdn-images.dzcdn.net/images/cover/${HASH}/500x500-000000-80-0-0.jpg`

    assert.equal(coverRequest(art, 120), `cover://art/${HASH}/120`)
    assert.equal(
        coverSource(`cover://art/${HASH}/120`),
        `https://cdn-images.dzcdn.net/images/cover/${HASH}/120x120-000000-80-0-0.jpg`
    )
})

test('refuses artwork from anywhere else, and any request it did not make', () => {
    assert.equal(coverRequest(`https://example.com/images/cover/${HASH}/1.jpg`, 120), null)
    assert.equal(coverRequest('javascript:alert(1)', 120), null)
    assert.equal(coverRequest(null, 120), null)
    for (const url of [
        `cover://art/${HASH}/9999`,
        `cover://art/${HASH}/120?x=1`,
        `cover://art/../../${HASH}/120`,
        'cover://example.com/a/120'
    ]) {
        assert.equal(coverSource(url), null)
    }
})

test('fetches a picture once, and tries again after a failure', async (t) => {
    let healthy = false
    const fetch = stubFetch(() =>
        healthy
            ? ({
                  ok: true,
                  headers: new Headers({ 'content-type': 'image/jpeg' }),
                  arrayBuffer: async () => new ArrayBuffer(4)
              } as Response)
            : response({}, { status: 500 })
    )
    t.after(fetch.restore)
    const load = () => loadCover(`cover://art/${HASH}/120`)

    assert.equal((await load()).status, 404)
    healthy = true
    assert.equal((await load()).status, 200)
    assert.equal((await load()).status, 200)
    assert.equal(fetch.calls.length, 2)
})

test('passes on nothing that is not a picture', async (t) => {
    const fetch = stubFetch(
        () =>
            ({
                ok: true,
                headers: new Headers({ 'content-type': 'text/html' }),
                arrayBuffer: async () => new ArrayBuffer(4)
            }) as Response
    )
    t.after(fetch.restore)

    assert.equal((await loadCover(`cover://art/${'a'.repeat(32)}/120`)).status, 404)
})

test('a figure on the edge of two bars belongs to the higher one', () => {
    const bins = binValues(
        [0.3, 0.6, 0.7, 1],
        { from: 0, to: 1, step: 0.1 },
        (from) => `${Math.round(from * 10)}`
    )

    assert.deepEqual(
        bins.filter(({ count }) => count > 0).map(({ label }) => label),
        ['3', '6', '7', '9']
    )
})

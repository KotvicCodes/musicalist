// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import test from 'node:test'
import assert from 'node:assert/strict'

import { blankRow } from '../src/api/lookup.js'
import { keepKnown } from '../src/merge.js'
import { songRow } from './helpers.js'

const before = songRow({ energy: 0.7, bpm: 120, wikiGenres: ['rock'], links: { wikidata: 'x' } })

test('fills the gaps of a partial answer with what was already known', () => {
    const after = songRow({ energy: null, bpm: 124, wikiGenres: [], links: {}, incomplete: true })
    const row = keepKnown(before, after, false)

    assert.equal(row.energy, 0.7)
    assert.equal(row.bpm, 124)
    assert.deepEqual(row.wikiGenres, ['rock'])
    assert.deepEqual(row.links, { wikidata: 'x' })
    assert.equal(row.incomplete, true)
})

test('keeps the song when the new search fails, and says that it did', () => {
    const after = { ...blankRow('Song'), error: 'Deezer did not answer in time.' }
    const row = keepKnown(before, after, false)

    assert.equal(row.title, before.title)
    assert.equal(row.energy, 0.7)
    assert.equal(row.incomplete, true)
    assert.equal(row.error, 'Deezer did not answer in time.')
})

test('takes a finished answer as it is', () => {
    const after = songRow({ energy: null, incomplete: false })

    assert.equal(keepKnown(before, after, false), after)
    assert.equal(keepKnown(before, after, true).energy, 0.7)
})

test('never mixes two songs', () => {
    const other = songRow({ deezerUrl: 'https://www.deezer.com/track/9', energy: null })

    assert.equal(keepKnown(before, other, true), other)
    assert.equal(keepKnown(null, other, true), other)
    assert.equal(keepKnown(before, blankRow('Song'), true).found, false)
})

test('compares the lengths it ends up with, not the ones it started from', () => {
    const lengths = { durationMs: 354_000, mbDurationMs: 354_000 }
    const old = songRow({ ...lengths, durationGapMs: 0, durationDisagrees: false })
    const after = songRow({
        durationMs: 400_000,
        mbDurationMs: null,
        durationGapMs: null,
        durationDisagrees: null,
        incomplete: true
    })
    const row = keepKnown(old, after, false)

    assert.equal(row.mbDurationMs, 354_000)
    assert.equal(row.durationGapMs, 46_000)
    assert.equal(row.durationDisagrees, true)
})

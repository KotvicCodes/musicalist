// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import test from 'node:test'
import assert from 'node:assert/strict'

import { keyName, mixesWith, relateKeys, tempoGap, toCamelotKey } from '../src/camelot.js'

//! Codes
const WHEEL: Record<string, string[]> = {
    '1A': ['Ab minor', 'G# minor'],
    '2A': ['Eb minor', 'D# minor'],
    '3A': ['Bb minor', 'A# minor'],
    '4A': ['F minor'],
    '5A': ['C minor'],
    '6A': ['G minor'],
    '7A': ['D minor'],
    '8A': ['A minor'],
    '9A': ['E minor'],
    '10A': ['B minor', 'Cb minor'],
    '11A': ['F# minor', 'Gb minor'],
    '12A': ['Db minor', 'C# minor'],
    '1B': ['B major', 'Cb major'],
    '2B': ['F# major', 'Gb major'],
    '3B': ['Db major', 'C# major'],
    '4B': ['Ab major', 'G# major'],
    '5B': ['Eb major', 'D# major'],
    '6B': ['Bb major', 'A# major'],
    '7B': ['F major'],
    '8B': ['C major'],
    '9B': ['G major'],
    '10B': ['D major'],
    '11B': ['A major'],
    '12B': ['E major']
}

test('gives every key its place on the wheel, however it is spelled', () => {
    for (const [code, names] of Object.entries(WHEEL)) {
        for (const name of names) assert.equal(toCamelotKey(name), code, name)
    }
    assert.equal(toCamelotKey('  c#  MINOR '), '12A')
})

test('has no code for anything that is not a key', () => {
    for (const value of [null, undefined, 42, '', 'A', 'H minor', 'A dorian', 'A minor x', 'minor A']) {
        assert.equal(toCamelotKey(value), null)
    }
})

test('names a key from its pitch class and mode', () => {
    assert.equal(keyName(0, 1), 'C major')
    assert.equal(keyName(11, 0), 'B minor')
    // -1 is how a source says it could not tell
    assert.equal(keyName(-1, 1), null)
    assert.equal(keyName(3, null), null)
    assert.equal(keyName('3', 1), null)
})

//! Compatibility
test('wraps from twelve back round to one', () => {
    assert.equal(relateKeys('12A', '1A'), 'adjacent')
    assert.equal(relateKeys('12A', '12B'), 'relative')
    assert.equal(relateKeys('12A', '1B'), 'clash')
    assert.equal(relateKeys('8A', '8A'), 'same')
    assert.equal(relateKeys('8A', '10A'), 'clash')
    assert.equal(relateKeys('8A', null), null)
})

test('hears half and double time as the same pulse', () => {
    assert.equal(tempoGap(87, 174), 0)
    assert.equal(tempoGap(174, 88), 1)
    assert.equal(tempoGap(120, 125), 5)
})

test('two songs mix when both the key and the tempo allow it', () => {
    const song = { bpm: 120, camelotKey: '8A' }

    assert.equal(mixesWith(song, { bpm: 126, camelotKey: '9A' }), true)
    assert.equal(mixesWith(song, { bpm: 60, camelotKey: '8B' }), true)
    assert.equal(mixesWith(song, { bpm: 130, camelotKey: '8A' }), false)
    assert.equal(mixesWith(song, { bpm: 120, camelotKey: '3A' }), false)
    assert.equal(mixesWith(song, { bpm: null, camelotKey: '8A' }), false)
    assert.equal(mixesWith(song, { bpm: 120, camelotKey: null }), false)
})

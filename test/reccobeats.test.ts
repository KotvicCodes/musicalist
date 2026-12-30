// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import test from 'node:test'
import assert from 'node:assert/strict'

import './fast-clock.js'
import { audioFeatures, BATCH_SIZE, extractAudioFeatures } from '../src/api/reccobeats.js'
import { response, stubFetch } from './helpers.js'

const entry = (overrides = {}) => ({
    isrc: 'USUG11904206',
    acousticness: 0.00143,
    danceability: 0.514,
    energy: 0.73,
    instrumentalness: 0.0000959,
    key: 1,
    liveness: 0.0897,
    loudness: -5.94,
    mode: 1,
    speechiness: 0.0598,
    tempo: 171.005,
    valence: 0.334,
    ...overrides
})

test('reads every feature, the tempo and the key', () => {
    assert.deepEqual(extractAudioFeatures(entry()), {
        energy: 0.73,
        danceability: 0.514,
        valence: 0.334,
        acousticness: 0.001,
        instrumentalness: 0,
        liveness: 0.09,
        speechiness: 0.06,
        loudnessDb: -5.9,
        featuresBpm: 171,
        featuresKey: 'Db major'
    })
})

test('leaves out a value that cannot be a reading', () => {
    const features = extractAudioFeatures(
        entry({ energy: 1.4, danceability: '0.5', valence: NaN, tempo: 0, key: -1 })
    )

    assert.equal(features.energy, null)
    assert.equal(features.danceability, null)
    assert.equal(features.valence, null)
    assert.equal(features.featuresBpm, null)
    assert.equal(features.featuresKey, null)
})

test('asks for a batch at a time and keeps one answer per ISRC', async (t) => {
    const fetch = stubFetch(() => response({ content: [entry(), entry({ energy: 0.1 }), null, {}] }))
    t.after(fetch.restore)

    const isrcs = Array.from({ length: BATCH_SIZE + 1 }, (_, index) => `USUG1190${4206 + index}`)
    const found = await audioFeatures(isrcs)

    assert.equal(fetch.calls.length, 2)
    assert.equal(found.size, 1)
    assert.equal(found.get('USUG11904206')?.energy, 0.73)
})

test('waits as long as it is told to and then tries again', async (t) => {
    let calls = 0
    const fetch = stubFetch(() => {
        calls += 1
        return calls === 1
            ? response({}, { status: 429, headers: { 'Retry-After': '0.4' } })
            : response({ content: [entry()] })
    })
    t.after(fetch.restore)

    assert.equal((await audioFeatures(['USUG11904206'])).size, 1)
    assert.ok(fetch.calls[1].at - fetch.calls[0].at >= 390)
})

test('tells an outage apart from a song it does not have', async (t) => {
    const down = stubFetch(() => response({}, { status: 500 }))
    await assert.rejects(() => audioFeatures(['USUG11904206'], undefined, { retryWaitMs: 1 }), {
        name: 'UnavailableError'
    })
    down.restore()

    const unknown = stubFetch(() => response({}, { status: 404 }))
    t.after(unknown.restore)
    assert.equal((await audioFeatures(['USUG11904206'])).size, 0)
})

test('holds the other requests back even after its own last attempt', async (t) => {
    const fetch = stubFetch((_url, _options, index) =>
        index < 3
            ? response({}, { status: 429, headers: { 'Retry-After': '2' } })
            : response({ content: [entry()] })
    )
    t.after(fetch.restore)

    await assert.rejects(() => audioFeatures(['USUG11904206']))
    await audioFeatures(['USUG11904206'])

    assert.ok(fetch.calls[3].at - fetch.calls[2].at >= 1900)
})

test('sends the recording code and nothing about the search', async (t) => {
    const fetch = stubFetch(() => response({ content: [] }))
    t.after(fetch.restore)

    await audioFeatures(['USUG11904206'])

    assert.equal(fetch.calls[0].url, 'https://api.reccobeats.com/v1/audio-features?ids=USUG11904206')
})

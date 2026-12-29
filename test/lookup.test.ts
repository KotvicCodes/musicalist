// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import test from 'node:test'
import assert from 'node:assert/strict'

import './fast-clock.js'
import { lookupSongs as runSongs, assembleRow, blankRow } from '../src/api/lookup.js'
import type { RowUpdate, SongRow } from '../src/types.js'
import type { DeezerTrack } from '../src/api/types.js'
import { compareDurations } from '../src/duration.js'
import { FALLBACK } from '../src/failure.js'
import { mapTrack } from '../src/api/deezer.js'
import { emptyAnalysis, emptyFeatures } from '../src/api/acousticbrainz.js'
import { emptyAudioFeatures } from '../src/api/reccobeats.js'
import { response, stubFetch, deezerHit, deezerTrack, deezerAlbum } from './helpers.js'

//! Helpers
const ID = 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19'

// Most tests run to the end, where every song has a row.
async function lookupSongs(...args: Parameters<typeof runSongs>): Promise<SongRow[]> {
    return (await runSongs(...args)).filter((row) => row !== null)
}

// One stub covering both services, so a run can be driven end to end. Songs are
// keyed by the query they are found under.
function stubEverything({
    tracks = {},
    mbDown = false,
    audio = null,
    features = null,
    listens = 0
}: {
    tracks?: Record<string, DeezerTrack>
    mbDown?: boolean
    audio?: { danceable: number } | null
    features?: Record<string, unknown> | null
    listens?: number
} = {}) {
    return stubFetch((url) => {
        if (url.includes('api.listenbrainz.org')) {
            if (!listens) return response([])
            return response([
                {
                    recording_mbid: 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19',
                    total_listen_count: listens,
                    total_user_count: 12
                }
            ])
        }

        if (url.includes('api.reccobeats.com')) {
            return response({ content: features ? [{ isrc: 'GBUM71029604', ...features }] : [] })
        }

        if (url.includes('acousticbrainz.org')) {
            if (!audio) return response({ message: 'Not found' }, { status: 404 })
            if (url.includes('/low-level')) {
                return response({
                    [ID]: {
                        '0': {
                            tonal: { key_key: 'A', key_scale: 'minor', key_strength: 0.7 },
                            rhythm: { bpm: 143.2 }
                        }
                    }
                })
            }
            const danceability = {
                all: { danceable: audio.danceable, not_danceable: 1 - audio.danceable },
                probability: audio.danceable,
                value: 'danceable'
            }
            return response({ [ID]: { '0': { highlevel: { danceability } } } })
        }

        if (url.includes('api.deezer.com')) {
            if (url.includes('/search')) {
                const query = new URL(url).searchParams.get('q') ?? ''
                const track = tracks[query]
                // Titled after the query, because Deezer's hits are now scored
                // against it and a stub answering everything with the same song
                // would be refused exactly as a real wrong hit is.
                return response({ data: track ? [deezerHit({ id: track.id, title: query })] : [] })
            }
            if (url.includes('/track/')) {
                const id = Number(url.split('/track/')[1])
                const track = Object.values(tracks).find((entry) => entry.id === id)
                return response(track || { error: { type: 'DataException', code: 800 } })
            }
            return response(deezerAlbum())
        }

        if (mbDown) throw new Error('ECONNRESET')

        if (url.includes('query='))
            return response({ recordings: [{ id: ID, isrcs: ['GBUM71029604'] }] })

        return response({
            id: 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19',
            'first-release-date': '1975-11-21',
            genres: [{ name: 'rock', count: 13 }],
            tags: [],
            releases: [
                { 'release-group': { 'primary-type': 'Album', 'first-release-date': '1975-11-21' } }
            ]
        })
    })
}

//! Blank Row
test('a blank row carries every field the renderer reads', () => {
    const row = blankRow('Nonsense')

    assert.equal(row.query, 'Nonsense')
    assert.equal(row.found, false)
    assert.equal(row.bpm, null)
    assert.equal(row.deezerUrl, null)
    assert.deepEqual(row.releaseDate, [])
    assert.deepEqual(row.wikiGenres, [])
    assert.deepEqual(row.deezerGenres, [])
    assert.deepEqual(row.genreWeights, [])
    assert.deepEqual(row.artists, [])

    // error is present on every row, not only the ones that went wrong, so the
    // exporter reads one field rather than guarding against its absence
    assert.ok('error' in row)
    assert.equal(row.error, null)
})

//! Happy Path
test('merges Deezer and MusicBrainz into one row', async (t) => {
    const fetch = stubEverything({ tracks: { 'Bohemian Rhapsody': deezerTrack() } })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['Bohemian Rhapsody'])

    assert.equal(row.found, true)
    assert.equal(row.title, 'Bohemian Rhapsody')
    assert.equal(row.author, 'Queen')
    assert.equal(row.bpm, 143.9)
    assert.deepEqual(row.deezerGenres, ['Rock'])
    assert.deepEqual(row.wikiGenres, ['rock'])
    // Deezer serves the 2011 reissue; MusicBrainz knows the original
    assert.deepEqual(row.releaseDate, ['2011-01-01'])
    assert.equal(row.originalReleaseDate, '1975-11-21')
    assert.equal(row.releaseType, 'Album')
})

test('shows a row at once and fills it in as the sources answer', async (t) => {
    const fetch = stubEverything({
        tracks: { 'Bohemian Rhapsody': deezerTrack() },
        features: { energy: 0.4 }
    })
    t.after(fetch.restore)

    const seen: RowUpdate[] = []
    await lookupSongs(['Bohemian Rhapsody', 'Nonsense'], {
        onProgress: (updates) => seen.push(...structuredClone(updates))
    })

    const song = seen.filter((update) => update.index === 0)
    assert.equal(song[0].row.title, 'Bohemian Rhapsody')
    assert.equal(song[0].pending, true)
    assert.deepEqual(song[0].row.wikiGenres, [])
    // the audio features do not wait for MusicBrainz
    assert.ok(song.some(({ row }) => row.energy === 0.4 && row.wikiGenres.length === 0))
    assert.equal(song.at(-1)!.pending, false)
    assert.deepEqual(song.at(-1)!.row.wikiGenres, ['rock'])

    const missed = seen.filter((update) => update.index === 1).at(-1)!
    assert.equal(missed.row.found, false)
    assert.equal(missed.pending, false)
})

test('keeps the order asked for, whatever order the answers come in', async (t) => {
    const everything = stubEverything({
        tracks: { Slow: deezerTrack({ id: 1 }), Quick: deezerTrack({ id: 2 }) }
    })
    t.after(everything.restore)
    const answer = globalThis.fetch
    globalThis.fetch = async (url, options) => {
        if (String(url).includes('q=Slow')) await new Promise((resolve) => setTimeout(resolve, 300))
        return answer(url, options)
    }

    const rows = await lookupSongs(['Slow', 'Quick'])

    assert.deepEqual(
        rows.map((row) => row.query),
        ['Slow', 'Quick']
    )
})

//! Misses
test('a song Deezer does not know still gets a row', async (t) => {
    const fetch = stubEverything({ tracks: {} })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['asdkjhaskdjh'])

    assert.equal(row.found, false)
    assert.equal(row.query, 'asdkjhaskdjh')
    assert.equal(row.title, null)
})

test('a MusicBrainz outage still yields a Deezer row', async (t) => {
    const fetch = stubEverything({ tracks: { 'Bohemian Rhapsody': deezerTrack() }, mbDown: true })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['Bohemian Rhapsody'])

    assert.equal(row.found, true)
    assert.equal(row.album, 'A Night at the Opera')
    assert.equal(row.bpm, 143.9)
    assert.deepEqual(row.wikiGenres, [])
    assert.equal(row.originalReleaseDate, null)
    // blanks from an outage are worth asking about again, so the row says so
    assert.equal(row.incomplete, true)
})

test('one broken song does not abort the rest of the list', async (t) => {
    const fetch = stubFetch((url) => {
        if (url.includes('api.deezer.com')) {
            if (url.includes('/search')) {
                const query = new URL(url).searchParams.get('q') ?? ''
                if (query === 'Broken') return response({}, { status: 500 })
                return response({ data: [deezerHit()] })
            }
            if (url.includes('/track/')) return response(deezerTrack())
            return response(deezerAlbum())
        }
        return response({ recordings: [] })
    })
    t.after(fetch.restore)

    const rows = await lookupSongs(['Broken', 'Bohemian Rhapsody'])

    assert.equal(rows.length, 2)
    assert.ok(rows[0].error)
    assert.equal(rows[0].found, false)
    assert.equal(rows[1].found, true)
})

//! Fatal Errors
test('a dead connection stops the run instead of failing every song', async (t) => {
    const fetch = stubFetch(() => {
        throw new Error('getaddrinfo ENOTFOUND')
    })
    t.after(fetch.restore)

    const seen: RowUpdate[] = []
    await assert.rejects(
        () => lookupSongs(['One', 'Two', 'Three'], { onProgress: (updates) => seen.push(...updates) }),
        { kind: 'network' }
    )

    assert.equal(seen.length, 0)
})

//! Audio Features
test('fills danceability from the archive when nothing better has it', async (t) => {
    const fetch = stubEverything({ tracks: { Bohemian: deezerTrack() }, audio: { danceable: 0.82 } })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['Bohemian'])

    assert.equal(row.danceability, 0.82)
    assert.equal(row.danceabilitySource, 'acousticbrainz')
    assert.ok(fetch.calls.some((call) => call.url.includes(`high-level?recording_ids=${ID}`)))
})

test('asks ReccoBeats about the other pressings when it has never seen this one', async (t) => {
    const everything = stubEverything({ tracks: { Bohemian: deezerTrack() } })
    t.after(everything.restore)
    const answer = globalThis.fetch
    globalThis.fetch = async (input, options) => {
        const url = String(input)
        if (url.includes(`/recording/${ID}`)) {
            return response({ id: ID, isrcs: ['GBUM71029604', 'GBAYE7500101'] })
        }
        if (url.includes('reccobeats') && url.includes('GBAYE7500101')) {
            return response({ content: [{ isrc: 'GBAYE7500101', energy: 0.4, tempo: 71 }] })
        }
        return answer(input, options)
    }

    const [row] = await lookupSongs(['Bohemian'])

    assert.equal(row.energy, 0.4)
    assert.equal(row.incomplete, false)
})

test('a song the archive has never seen keeps every other field', async (t) => {
    // Coverage is partial by design, so a miss has to look like Deezer's
    // missing BPM: blank, with the rest of the row intact.
    const fetch = stubEverything({ tracks: { Bohemian: deezerTrack() } })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['Bohemian'])

    assert.equal(row.danceability, null)
    assert.equal(row.moodHappy, null)
    assert.equal(row.found, true)
    assert.equal(row.title, 'Bohemian Rhapsody')
    assert.equal(row.originalReleaseDate, '1975-11-21')
})

test('does not call the archive when MusicBrainz found no recording', async (t) => {
    const fetch = stubEverything({ tracks: { Bohemian: deezerTrack() }, mbDown: true })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['Bohemian'])

    assert.equal(row.found, true)
    assert.equal(row.danceability, null)
    assert.equal(
        fetch.calls.some((call) => call.url.includes('acousticbrainz.org')),
        false
    )
})

test('a blank row carries the audio fields too, so every row is the same shape', () => {
    const row = blankRow('Missing')

    assert.equal('danceability' in row, true)
    assert.equal('moodHappy' in row, true)
    assert.equal('instrumental' in row, true)
    assert.equal(row.danceability, null)
})

//! Stopping
// The signal is checked between songs and passed down into the requests, so a
// stop lands without waiting out whatever was in flight.
test('stops at once, keeping what had arrived and owning up to the rest', async (t) => {
    const everything = stubEverything({ tracks: { One: deezerTrack({ id: 1 }) } })
    t.after(everything.restore)
    const answer = globalThis.fetch
    globalThis.fetch = async (url, options) =>
        String(url).includes('q=Two')
            ? new Promise((_resolve, reject) =>
                  options?.signal?.addEventListener('abort', () => reject(options.signal!.reason))
              )
            : answer(url, options)

    const controller = new AbortController()
    const last = new Map<number, RowUpdate>()
    const started = Date.now()
    const rows = await runSongs(['One', 'Two'], {
        signal: controller.signal,
        onProgress: (updates) => {
            for (const update of updates) last.set(update.index, update)
            controller.abort()
        }
    })

    assert.ok(Date.now() - started < 1000)
    assert.equal(rows[0]?.found, true)
    assert.equal(rows[0]?.incomplete, true)
    assert.equal(rows[1], null)
    assert.equal(last.get(0)?.pending, false)
})

test('says nothing more once it has returned', async (t) => {
    const fetch = stubEverything({ tracks: { One: deezerTrack({ id: 1 }) } })
    t.after(fetch.restore)

    const controller = new AbortController()
    let updates = 0
    await runSongs(['One'], {
        signal: controller.signal,
        onProgress: () => {
            updates += 1
            controller.abort()
        }
    })
    const atReturn = updates
    await new Promise((resolve) => setTimeout(resolve, 300))

    assert.equal(updates, atReturn)
})

test('emits nothing at all for a run stopped before it started', async (t) => {
    const fetch = stubEverything({ tracks: { One: { id: 1 } } })
    t.after(fetch.restore)

    const controller = new AbortController()
    controller.abort()

    const seen: RowUpdate[] = []
    const rows = await lookupSongs(['One'], {
        signal: controller.signal,
        onProgress: (updates) => seen.push(...updates)
    })

    assert.deepEqual(rows, [])
    assert.deepEqual(seen, [])
    assert.equal(fetch.calls.length, 0)
})

test('a stopped request does not leave a row blaming the song', async (t) => {
    const controller = new AbortController()

    // Deezer rejects the way an aborted fetch does, once the run is stopped.
    const fetch = stubFetch(() => {
        controller.abort()
        throw new DOMException('This operation was aborted', 'AbortError')
    })
    t.after(fetch.restore)

    const rows = await lookupSongs(['One'], { signal: controller.signal })

    assert.deepEqual(rows, [])
})

test('runs to the end when no signal is given at all', async (t) => {
    const fetch = stubEverything({ tracks: { One: { id: 1 }, Two: { id: 2 } } })
    t.after(fetch.restore)

    const rows = await lookupSongs(['One', 'Two'])

    assert.equal(rows.length, 2)
})

//! Duration Cross-check
// Two independent sources disagreeing about the same recording is the cheapest
// wrong-match signal available, and both numbers are already in hand.
test('flags a wide gap between what Deezer served and what MusicBrainz holds', () => {
    // a live take against the studio original
    const wide = compareDurations(354_000, 412_000)

    assert.equal(wide.durationGapMs, 58_000)
    assert.equal(wide.durationDisagrees, true)
})

test('accepts the small gap two catalogues normally have', () => {
    const close = compareDurations(354_000, 353_000)

    assert.equal(close.durationGapMs, 1000)
    assert.equal(close.durationDisagrees, false)
})

test('says nothing at all when either side has no duration', () => {
    // false would read as "these agree", which is not what a missing number says
    assert.deepEqual(compareDurations(354_000, null), {
        durationGapMs: null,
        durationDisagrees: null
    })
    assert.deepEqual(compareDurations(null, 354_000), {
        durationGapMs: null,
        durationDisagrees: null
    })
    assert.deepEqual(compareDurations(0, 354_000), { durationGapMs: null, durationDisagrees: null })
})

//! Musical Key
test('takes the key from the archive when nothing better has it', async (t) => {
    const fetch = stubEverything({ tracks: { Bohemian: deezerTrack() }, audio: { danceable: 0.82 } })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['Bohemian'])

    assert.equal(row.musicalKey, 'A minor')
    assert.equal(row.camelotKey, '8A')
    assert.equal(row.keySource, 'acousticbrainz')
})

test('does not pay for a low-level call the archive cannot answer', async (t) => {
    // The archive returns every classifier together or none at all, so a miss
    // on the high-level call means the second request is wasted.
    const fetch = stubEverything({ tracks: { Bohemian: deezerTrack() } })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['Bohemian'])

    assert.equal(row.musicalKey, null)
    assert.ok(!fetch.calls.some((call) => call.url.includes('/low-level')))
})

test('fills a tempo Deezer does not have from the next best source', async (t) => {
    const fetch = stubEverything({
        tracks: { Bohemian: deezerTrack({ bpm: 0 }) },
        audio: { danceable: 0.82 }
    })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['Bohemian'])

    assert.equal(row.bpm, 143.2)
    assert.equal(row.bpmSource, 'acousticbrainz')
})

// Which source wins must not depend on which one happened to answer first.
test('picks each figure from the source trusted most for it', () => {
    const track = { ...mapTrack(deezerTrack()), matchScore: 1, matchConfidence: 'high' as const }
    const features = {
        ...emptyAudioFeatures(),
        danceability: 0.4,
        featuresBpm: 71.1,
        featuresKey: 'C minor'
    }
    const archive = {
        ...emptyFeatures(),
        ...emptyAnalysis(),
        archiveDanceability: 0.9,
        archiveBpm: 140,
        archiveKey: 'A minor'
    }

    const row = assembleRow('Bohemian', { track, features, archive })
    assert.equal(row.bpm, 143.9)
    assert.equal(row.bpmSource, 'deezer')
    assert.equal(row.danceability, 0.4)
    assert.equal(row.danceabilitySource, 'reccobeats')
    assert.equal(row.archiveDanceability, 0.9)
    assert.equal(row.camelotKey, '5A')

    const untimed = assembleRow('Bohemian', { track: { ...track, bpm: null }, features, archive })
    assert.equal(untimed.bpm, 71.1)
    assert.equal(untimed.bpmSource, 'reccobeats')
})

//! Popularity
test('fetches popularity once for songs that arrive together and merges it in', async (t) => {
    const fetch = stubEverything({
        tracks: { Bohemian: deezerTrack(), Another: deezerTrack({ id: 43, title: 'Another' }) },
        listens: 91_204
    })
    t.after(fetch.restore)

    const rows = await lookupSongs(['Bohemian', 'Another'])
    const calls = fetch.calls.filter((call) => call.url.includes('api.listenbrainz.org'))

    assert.equal(calls.length, 1)
    assert.equal(rows[0].listenCount, 91_204)
    assert.equal(rows[0].listenerCount, 12)
})

test('a popularity outage costs the counts, not the run', async (t) => {
    const fetch = stubFetch((url) => {
        if (url.includes('api.listenbrainz.org')) throw new Error('ECONNRESET')
        if (url.includes('acousticbrainz.org')) return response({}, { status: 404 })
        if (url.includes('api.deezer.com')) {
            if (url.includes('/search')) {
                return response({ data: [deezerHit({ title: 'Bohemian Rhapsody' })] })
            }
            if (url.includes('/track/')) return response(deezerTrack())
            return response(deezerAlbum())
        }
        if (url.includes('query='))
            return response({ recordings: [{ id: ID, isrcs: ['GBUM71029604'] }] })
        return response({
            id: 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19',
            genres: [],
            tags: [],
            releases: []
        })
    })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['Bohemian Rhapsody'])

    assert.equal(row.found, true)
    assert.equal(row.listenCount, null)
    // Asking again could fill it in, so the row says so.
    assert.equal(row.incomplete, true)
})

//! Sources That Do Not Answer
// Puts something in front of the stub for the addresses that contain `part`.
function intercept(part: string, handler: (pass: () => Promise<Response>) => Promise<Response>) {
    const pass = globalThis.fetch
    globalThis.fetch = (url, options) =>
        String(url).includes(part) ? handler(() => pass(url, options)) : pass(url, options)
}

test('an archive that is down only matters to a song that needed it', async (t) => {
    const down = async () => {
        throw new Error('ECONNRESET')
    }
    const covered = stubEverything({
        tracks: { One: deezerTrack({ id: 1 }) },
        features: { danceability: 0.5, key: 9, mode: 0, tempo: 120 }
    })
    intercept('acousticbrainz.org', down)
    const [complete] = await lookupSongs(['One'])
    covered.restore()
    assert.equal(complete.musicalKey, 'A minor')
    assert.equal(complete.incomplete, false)

    const uncovered = stubEverything({ tracks: { One: deezerTrack({ id: 1 }) } })
    t.after(uncovered.restore)
    intercept('acousticbrainz.org', down)
    const [lacking] = await lookupSongs(['One'])
    assert.equal(lacking.incomplete, true)
})

test('a tempo only the archive might have counts as needing it', async (t) => {
    const fetch = stubEverything({
        tracks: { One: deezerTrack({ id: 1, bpm: 0 }) },
        features: { danceability: 0.5, key: 9, mode: 0 }
    })
    t.after(fetch.restore)
    intercept('acousticbrainz.org', async () => {
        throw new Error('ECONNRESET')
    })

    const [row] = await lookupSongs(['One'])

    assert.equal(row.bpm, null)
    assert.equal(row.danceability, 0.5)
    assert.equal(row.incomplete, true)
})

test('waits for a slow archive even when the recording lookup failed', async (t) => {
    const fetch = stubEverything({ tracks: { One: deezerTrack({ id: 1 }) }, audio: { danceable: 0.9 } })
    t.after(fetch.restore)
    intercept(`/recording/${ID}`, async () => response({}, { status: 500 }))
    intercept('acousticbrainz.org', async (pass) => {
        await new Promise((resolve) => setTimeout(resolve, 2000))
        return pass()
    })

    let updates = 0
    const [row] = await lookupSongs(['One'], { onProgress: () => void (updates += 1) })
    const heard = updates
    await new Promise((resolve) => setTimeout(resolve, 6000))

    assert.equal(row.danceability, 0.9)
    assert.equal(row.incomplete, true)
    assert.equal(updates, heard)
})

test('uses the recording code from the track detail when the search left it out', async (t) => {
    const fetch = stubEverything({
        tracks: { One: deezerTrack({ id: 1 }) },
        features: { energy: 0.7 }
    })
    t.after(fetch.restore)
    intercept('api.deezer.com/search', async () =>
        response({ data: [deezerHit({ id: 1, title: 'One', isrc: undefined })] })
    )

    const [row] = await lookupSongs(['One'])

    assert.equal(row.isrc, 'GBUM71029604')
    assert.equal(row.energy, 0.7)
    assert.ok(fetch.calls.some(({ url }) => /query=isrc/.test(url)))
})

//! Row-level Failure Messages
// failure.js keeps the list of error kinds whose message was written for the
// user. Everything else is a bug, and its message can carry internals, a path
// or a fragment of a response. A row's `error` is rendered on its card and
// written to the export, so it has to go through the same gate the run-level
// failure does rather than carry whatever was thrown.
// A throw from inside fetch is a dead connection, which the client maps to
// 'network' and the run rethrows by design. The case this is about is the other
// one: the response arrived and something downstream of it threw, which is a bug
// in this app's own mapping rather than a condition the user can act on. A title
// that explodes when read is the cheapest way to stage one.
const explodingTitle = (message: string) => ({
    id: 42,
    title: {
        toString() {
            throw new TypeError(message)
        }
    }
})

test('an unexpected throw never puts its own message on the row', async (t) => {
    const secret = "Cannot read properties of undefined (reading '/Users/kotvic/private/notes')"
    const fetch = stubFetch((url) => {
        if (url.includes('api.deezer.com') && url.includes('/search')) {
            return response({ data: [explodingTitle(secret)] })
        }
        return response({}, { status: 404 })
    })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['Bohemian Rhapsody'])

    assert.equal(row.found, false)
    assert.equal(row.error, FALLBACK)
    assert.ok(!row.error.includes('/Users/kotvic'))
})

test('a reportable failure still says what the client wrote', async (t) => {
    const fetch = stubFetch((url) => {
        // What a deadline looks like from inside fetch. The Deezer client maps
        // it to kind 'timeout', which is on the reportable list, so the sentence
        // it wrote is the one that has to survive the gate.
        if (url.includes('api.deezer.com') && url.includes('/search')) {
            const err = new Error('The operation was aborted due to timeout')
            err.name = 'TimeoutError'
            throw err
        }
        return response({}, { status: 404 })
    })
    t.after(fetch.restore)

    const [row] = await lookupSongs(['Bohemian Rhapsody'])

    assert.equal(row.found, false)
    assert.equal(row.error, 'Deezer did not answer in time.')
})

test('one song failing does not stop the ones after it', async (t) => {
    const fetch = stubFetch((url) => {
        if (url.includes('api.deezer.com') && url.includes('/search')) {
            const query = new URL(url).searchParams.get('q') ?? ''
            if (query === 'Bad Song') return response({ data: [explodingTitle('internal detail')] })
            return response({ data: [deezerHit({ title: query })] })
        }
        if (url.includes('api.deezer.com/track/')) return response(deezerTrack())
        if (url.includes('api.deezer.com')) return response(deezerAlbum())
        return response({}, { status: 404 })
    })
    t.after(fetch.restore)

    const rows = await lookupSongs(['Bad Song', 'Bohemian Rhapsody'])

    assert.equal(rows.length, 2)
    assert.equal(rows[0].error, FALLBACK)
    assert.equal(rows[1].error, null)
})

//! Session Memory
test('does not ask again for a song already finished this session', async (t) => {
    const fetch = stubEverything({
        tracks: { One: deezerTrack({ id: 1 }), Two: deezerTrack({ id: 2 }) }
    })
    t.after(fetch.restore)
    const memory = new Map<string, SongRow>()

    await lookupSongs(['One'], { memory })
    const before = fetch.calls.length
    const rows = await lookupSongs(['ONE', 'Two'], { memory })

    assert.equal(rows.length, 2)
    assert.equal(rows[0].query, 'ONE')
    assert.equal(rows[0].found, true)
    assert.ok(!fetch.calls.slice(before).some((call) => /q=one/i.test(call.url)))

    const remembered = fetch.calls.length
    await lookupSongs(['One'], { memory, fresh: true })
    assert.ok(fetch.calls.length > remembered)
})

test('does not remember a song that came back with holes in it', async (t) => {
    const fetch = stubEverything({ tracks: { One: deezerTrack({ id: 1 }) }, mbDown: true })
    t.after(fetch.restore)
    const memory = new Map<string, SongRow>()

    await lookupSongs(['One', 'Nonsense'], { memory })

    assert.equal(memory.size, 0)
})

// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import test from 'node:test'
import assert from 'node:assert/strict'

import './fast-clock.js'
import {
    startRun,
    resolveIsrcs,
    searchRecording,
    lookupRecording,
    withoutEdition,
    extractRecording,
    canonicalReleaseGroup,
    rankRecordings,
    escapeQuery,
    request,
    rankNamed
} from '../src/api/musicbrainz.js'
import { response, stubFetch } from './helpers.js'

//! Identifiers
// Every MusicBrainz id is a UUID and the client now refuses anything that is
// not one, so a fixture can no longer use a descriptive string as an id. This
// keeps the descriptions readable: each name gets its own stable UUID, and the
// tests below say `mbid('original')` where they used to say `'original'`.
const minted = new Map<string, string>()

function mbid(name: string): string {
    if (!minted.has(name)) {
        const nth = String(minted.size + 1).padStart(12, '0')
        minted.set(name, `00000000-0000-4000-8000-${nth}`)
    }
    return minted.get(name)!
}

const ID = 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19'

const pickRecording = (recordings: Parameters<typeof rankRecordings>[0]) =>
    rankRecordings(recordings)[0] ?? null

//! Fixtures
const releaseGroup = (overrides = {}) => ({
    title: 'A Night at the Opera',
    'primary-type': 'Album',
    'secondary-types': [],
    'first-release-date': '1975-11-21',
    genres: [],
    tags: [],
    ...overrides
})

const recording = (overrides = {}) => ({
    id: 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19',
    title: 'Bohemian Rhapsody',
    'first-release-date': '1975-11-21',
    genres: [
        { name: 'rock', count: 13 },
        { name: 'hard rock', count: 9 },
        { name: 'pop', count: 1 }
    ],
    tags: [{ name: 'album rock', count: 5 }],
    releases: [{ 'release-group': releaseGroup() }],
    ...overrides
})

//! Ranking
test('ranks genres by vote count, alphabetically on ties', () => {
    const ranked = rankNamed(
        [
            { name: 'pop', count: 2 },
            { name: 'rock', count: 9 },
            { name: 'blues', count: 2 }
        ],
        10
    )

    assert.deepEqual(
        ranked.map((genre) => genre.name),
        ['rock', 'blues', 'pop']
    )
})

test('ignores nameless entries and non-arrays', () => {
    assert.deepEqual(rankNamed([{ count: 3 }, null], 5), [])
    assert.deepEqual(rankNamed(undefined, 5), [])
})

//! Release Groups
test('picks the earliest release group out of many', () => {
    const group = canonicalReleaseGroup([
        {
            'release-group': releaseGroup({
                title: 'Later Album',
                'first-release-date': '1981-10-26'
            })
        },
        { 'release-group': releaseGroup({ title: 'A Night at the Opera' }) },
        {
            'release-group': releaseGroup({
                title: 'Middle Album',
                'first-release-date': '1979-06-22'
            })
        }
    ])
    assert.ok(group)

    assert.equal(group.title, 'A Night at the Opera')
})

test('prefers an original release over an earlier repackaging', () => {
    // A live album or compilation predating the studio album must not be the
    // one that describes the song.
    const group = canonicalReleaseGroup([
        {
            'release-group': releaseGroup({
                title: 'Live Killers',
                'first-release-date': '1970-01-01',
                'secondary-types': ['Live']
            })
        },
        { 'release-group': releaseGroup({ title: 'A Night at the Opera' }) }
    ])
    assert.ok(group)

    assert.equal(group.title, 'A Night at the Opera')
})

test('falls back to a repackaging when that is all there is', () => {
    const group = canonicalReleaseGroup([
        {
            'release-group': releaseGroup({
                title: 'Greatest Hits',
                'secondary-types': ['Compilation']
            })
        }
    ])
    assert.ok(group)

    assert.equal(group.title, 'Greatest Hits')
})

test('breaks a date tie in favour of the album over the single', () => {
    const group = canonicalReleaseGroup([
        {
            'release-group': releaseGroup({ title: 'Bohemian Rhapsody', 'primary-type': 'Single' })
        },
        { 'release-group': releaseGroup({ title: 'A Night at the Opera', 'primary-type': 'Album' }) }
    ])
    assert.ok(group)

    assert.equal(group.title, 'A Night at the Opera')
})

test('tolerates release groups with no date at all', () => {
    const group = canonicalReleaseGroup([
        { 'release-group': releaseGroup({ title: 'Undated', 'first-release-date': undefined }) },
        { 'release-group': releaseGroup({ title: 'Dated', 'first-release-date': '1990-01-01' }) }
    ])
    assert.ok(group)

    assert.equal(group.title, 'Dated')
})

test('returns null when there are no releases', () => {
    assert.equal(canonicalReleaseGroup([]), null)
    assert.equal(canonicalReleaseGroup(undefined), null)
})

//! Search Candidates
test('prefers an original recording over equally scoring compilations', () => {
    // Reproduces what MusicBrainz actually returns for a famous song: hundreds
    // of recordings all scoring 100, most of them compilation appearances.
    const id = pickRecording([
        {
            id: mbid('comp-1'),
            score: 100,
            'first-release-date': '1994',
            releases: [{ 'release-group': releaseGroup({ 'secondary-types': ['Compilation'] }) }]
        },
        {
            id: mbid('original'),
            score: 100,
            'first-release-date': '1991-09-10',
            releases: [{ 'release-group': releaseGroup({ 'secondary-types': [] }) }]
        },
        {
            id: mbid('live-1'),
            score: 100,
            'first-release-date': '1992',
            releases: [{ 'release-group': releaseGroup({ 'secondary-types': ['Live'] }) }]
        }
    ])

    assert.equal(id, mbid('original'))
})

test('prefers an original recording over an orphan with no releases', () => {
    const id = pickRecording([
        {
            id: mbid('orphan'),
            score: 100,
            'first-release-date': '1970-01-01',
            releases: []
        },
        {
            id: mbid('studio'),
            score: 100,
            'first-release-date': '1975-11-21',
            releases: [{ 'release-group': releaseGroup() }]
        }
    ])

    assert.equal(id, mbid('studio'))
})

test('prefers an orphan recording over one that only appears on repackagings', () => {
    const id = pickRecording([
        {
            id: mbid('comp-only'),
            score: 100,
            'first-release-date': '1970-01-01',
            releases: [{ 'release-group': releaseGroup({ 'secondary-types': ['Compilation'] }) }]
        },
        {
            id: mbid('orphan-only'),
            score: 100,
            'first-release-date': '1975-11-21',
            releases: []
        }
    ])

    assert.equal(id, mbid('orphan-only'))
})

test('prefers clean studio audio over a video or disambiguated take on a date tie', () => {
    assert.equal(
        pickRecording([
            {
                id: mbid('music-video'),
                score: 100,
                'first-release-date': '1975-11-21',
                video: true,
                releases: [{ 'release-group': releaseGroup() }]
            },
            {
                id: mbid('clean-audio'),
                score: 100,
                'first-release-date': '1975-11-21',
                video: false,
                releases: [{ 'release-group': releaseGroup() }]
            }
        ]),
        mbid('clean-audio')
    )

    assert.equal(
        pickRecording([
            {
                id: mbid('live-take'),
                score: 100,
                'first-release-date': '1975-11-21',
                disambiguation: 'live',
                releases: [{ 'release-group': releaseGroup() }]
            },
            {
                id: mbid('studio-take'),
                score: 100,
                'first-release-date': '1975-11-21',
                releases: [{ 'release-group': releaseGroup() }]
            }
        ]),
        mbid('studio-take')
    )
})

test('never drops below the top score', () => {
    const id = pickRecording([
        { id: mbid('best'), score: 100, releases: [] },
        {
            id: mbid('worse-but-original'),
            score: 40,
            'first-release-date': '1960',
            releases: [{ 'release-group': releaseGroup() }]
        }
    ])

    assert.equal(id, mbid('best'))
})

test('picks the earliest among equally original candidates', () => {
    const id = pickRecording([
        {
            id: mbid('later'),
            score: 100,
            'first-release-date': '1999',
            releases: [{ 'release-group': releaseGroup() }]
        },
        {
            id: mbid('earlier'),
            score: 100,
            'first-release-date': '1975',
            releases: [{ 'release-group': releaseGroup() }]
        }
    ])

    assert.equal(id, mbid('earlier'))
})

test('returns null for an empty candidate list', () => {
    assert.equal(pickRecording([]), null)
    assert.equal(pickRecording(undefined), null)
})

//! Extraction
test('extracts genres, original date and release typing', () => {
    const result = extractRecording(recording())

    assert.equal(result.mbRecordingId, 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19')
    assert.equal(result.originalReleaseDate, '1975-11-21')
    assert.equal(result.releaseType, 'Album')
    assert.deepEqual(result.wikiGenres, ['rock', 'hard rock', 'pop'])
    assert.deepEqual(result.genreWeights[0], { name: 'rock', count: 13 })
    assert.deepEqual(result.tags, ['album rock'])
})

test('falls back to release group genres when the recording has none', () => {
    const result = extractRecording(
        recording({
            genres: [],
            tags: [],
            releases: [
                {
                    'release-group': releaseGroup({
                        genres: [{ name: 'progressive rock', count: 4 }],
                        tags: [{ name: 'seventies', count: 2 }]
                    })
                }
            ]
        })
    )

    assert.deepEqual(result.wikiGenres, ['progressive rock'])
    assert.deepEqual(result.tags, ['seventies'])
})

test('returns a usable empty shape when both levels are bare', () => {
    const result = extractRecording(recording({ genres: [], tags: [], releases: [] }))

    assert.deepEqual(result.wikiGenres, [])
    assert.deepEqual(result.genreWeights, [])
    assert.equal(result.releaseType, null)
    assert.deepEqual(result.releaseSecondaryTypes, [])
    // the recording still knows its own first release date
    assert.equal(result.originalReleaseDate, '1975-11-21')
})

test('carries secondary types through', () => {
    const result = extractRecording(
        recording({
            releases: [
                {
                    'release-group': releaseGroup({
                        'primary-type': 'Album',
                        'secondary-types': ['Live', 'Compilation']
                    })
                }
            ]
        })
    )

    assert.deepEqual(result.releaseSecondaryTypes, ['Live', 'Compilation'])
})

test('handles a missing recording without throwing', () => {
    const result = extractRecording(null)

    assert.equal(result.mbRecordingId, null)
    assert.deepEqual(result.wikiGenres, [])
})

//! Query Escaping
test('escapes Lucene syntax in song titles', () => {
    assert.equal(escapeQuery('Where Is My Mind?'), 'Where Is My Mind\\?')
    assert.equal(escapeQuery('D.A.N.C.E (Remix)'), 'D.A.N.C.E \\(Remix\\)')
    assert.equal(escapeQuery('Song: "Quoted"'), 'Song\\: \\"Quoted\\"')
})

//! Lookup
test('resolves many ISRCs in one request', async (t) => {
    const fetch = stubFetch(() =>
        response({
            recordings: [
                { id: mbid('queen'), isrcs: ['GBUM71029604'] },
                { id: mbid('nirvana'), isrcs: ['USGF19942501', 'USGF10000001'] }
            ]
        })
    )
    t.after(fetch.restore)

    const found = await resolveIsrcs(['GBUM71029604', 'USGF19942501', 'USUG11904206'])

    assert.equal(fetch.calls.length, 1)
    assert.equal(
        new URL(fetch.calls[0].url).searchParams.get('query'),
        'isrc:(GBUM71029604 OR USGF19942501 OR USUG11904206)'
    )
    assert.deepEqual(found.get('GBUM71029604'), [mbid('queen')])
    assert.deepEqual(found.get('USGF19942501'), [mbid('nirvana')])
    assert.equal(found.has('USUG11904206'), false)
})

test('keeps anything that is not an ISRC out of the search expression', async (t) => {
    const fetch = stubFetch(() => response({ recordings: [] }))
    t.after(fetch.restore)

    await resolveIsrcs(['GBUM71029604', '*) OR artist:(a', 'NOPE'])
    assert.equal(new URL(fetch.calls[0].url).searchParams.get('query'), 'isrc:(GBUM71029604)')

    await resolveIsrcs(['NOPE'])
    assert.equal(fetch.calls.length, 1)
})

// A reissue keeps the original ISRC, so one code can name several recordings.
// The remaster is a real hit, not a bad match, so only the date separates them.
test('puts the original first when one ISRC covers a remaster too', async (t) => {
    const isrcs = ['USGF19942501']
    const fetch = stubFetch(() =>
        response({
            recordings: [
                // the search scored the remaster higher, which says nothing here
                { id: mbid('remaster'), score: 100, isrcs, 'first-release-date': '2021-11-10' },
                { id: mbid('original'), score: 80, isrcs, 'first-release-date': '1991-09-10' }
            ]
        })
    )
    t.after(fetch.restore)

    const found = await resolveIsrcs(isrcs)

    assert.deepEqual(found.get('USGF19942501'), [mbid('original'), mbid('remaster')])
})

// The ISRC payload has no scores and no releases, so the ranking has to survive
// both being absent rather than reading them off undefined.
test('ranks ISRC hits that carry no score or releases', () => {
    assert.equal(
        pickRecording([
            { id: mbid('late'), 'first-release-date': '2021-11-10' },
            { id: mbid('early'), 'first-release-date': '1991-09-10' }
        ]),
        mbid('early')
    )
})

// An undated entry must not win by default, but it is still better than nothing.
test('keeps an undated ISRC hit behind a dated one', () => {
    assert.equal(
        pickRecording([{ id: mbid('undated') }, { id: mbid('dated'), 'first-release-date': '1991' }]),
        mbid('dated')
    )
    assert.equal(pickRecording([{ id: mbid('only') }]), mbid('only'))
})

//! Identifier Validation
// A recording id is spliced into a URL path and used as the key for two other
// services, so a response that puts something other than a UUID there must not
// be followed. The host is fixed, so the ceiling on this is reaching a path on
// musicbrainz.org the app never meant to request, or truncating the query with
// a `?` so `inc=` is dropped and the row comes back empty either way.
test('refuses a recording id that is not a UUID', () => {
    assert.equal(pickRecording([{ id: '../../../etc/passwd' }]), null)
    assert.equal(pickRecording([{ id: 'rec-1?fmt=json&inc=' }]), null)
    assert.equal(pickRecording([{ id: 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19/../other' }]), null)
    assert.equal(pickRecording([{ id: 42 }]), null)
    assert.equal(pickRecording([{ id: null }]), null)
})

test('never hands on a recording whose id failed the check', async (t) => {
    const fetch = stubFetch(() =>
        response({ recordings: [{ id: '../../release/1', isrcs: ['GBUM71029604'] }] })
    )
    t.after(fetch.restore)

    assert.equal((await resolveIsrcs(['GBUM71029604'])).size, 0)
    assert.equal(await searchRecording('Bohemian Rhapsody', null), null)
})

test('drops a recording lookup whose own id is not a UUID', () => {
    // The id checked above is the one chosen from a search. This is the second
    // one: what the recording lookup itself reports, which becomes the key
    // AcousticBrainz and ListenBrainz are queried by.
    const result = extractRecording(recording({ id: 'not-a-uuid' }))

    assert.equal(result.mbRecordingId, null)
    assert.deepEqual(result.wikiGenres, [])
})

test('leaves the cover art URL off when the release group id is not a UUID', () => {
    const result = extractRecording(
        recording({
            releases: [{ 'release-group': releaseGroup({ id: 'evil/../../x' }) }]
        })
    )

    assert.equal(result.coverArtUrl, null)
    // The rest of the row still stands: a bad group id costs the artwork, not
    // the genres that arrived in the same response.
    assert.deepEqual(result.wikiGenres, ['rock', 'hard rock', 'pop'])
})

test('accepts a UUID in either case', () => {
    const upper = 'F6D2C1A4-7B3E-4C58-9A01-2D5E8B7C4A19'
    assert.equal(pickRecording([{ id: upper }]), upper)
})

test('searches by title and artist when there is no ISRC to go by', async (t) => {
    const fetch = stubFetch(() => response({ recordings: [{ id: mbid('rec-2') }] }))
    t.after(fetch.restore)

    assert.equal(await searchRecording('Wonderwall (Remastered 2014)', 'Oasis'), mbid('rec-2'))
    // MusicBrainz does not write the edition into the title
    assert.equal(
        new URL(fetch.calls[0].url).searchParams.get('query'),
        'recording:"Wonderwall" AND artist:"Oasis"'
    )
})

test('drops an edition from a title, and nothing else in brackets', () => {
    assert.equal(withoutEdition('Dreams (2004 Remaster)'), 'Dreams')
    assert.equal(withoutEdition('Heroes - 2017 Remaster'), 'Heroes')
    assert.equal(withoutEdition('Titanium (feat. Sia)'), 'Titanium')
    assert.equal(withoutEdition('Paint It, Black (Original Single Mono Version)'), 'Paint It, Black')
    assert.equal(withoutEdition("(Don't Fear) The Reaper"), "(Don't Fear) The Reaper")
    assert.equal(withoutEdition('One (Live)'), 'One (Live)')
    assert.equal(withoutEdition('Around the World - Remix'), 'Around the World - Remix')
    assert.equal(withoutEdition('(Remastered)'), '(Remastered)')
})

test('identifies itself to MusicBrainz with the current version', async (t) => {
    // MusicBrainz requires a descriptive User-Agent and blocks anonymous traffic,
    // so this header is not optional and must not go stale across releases.
    const fetch = stubFetch(() => response({ recordings: [] }))
    t.after(fetch.restore)

    await lookupRecording(ID)

    const sent = new Headers(fetch.calls[0].options.headers).get('User-Agent')
    assert.ok(sent)
    assert.match(sent, /^Musicalist\/\d+\.\d+\.\d+ \( https:\/\/github\.com\//)
    assert.ok(sent.includes(require('../package.json').version))
})

test('spaces requests at least a second apart', async (t) => {
    const fetch = stubFetch(() => response(recording()))
    t.after(fetch.restore)

    await Promise.all([lookupRecording(ID), lookupRecording(ID)])

    assert.equal(fetch.calls.length, 2)
    assert.ok(
        fetch.calls[1].at - fetch.calls[0].at >= 1000,
        `expected a throttle gap, got ${fetch.calls[1].at - fetch.calls[0].at}ms`
    )
})

test('says so when it could not be reached, which is not the same as having nothing', async (t) => {
    const fetch = stubFetch(() => {
        throw new Error('ECONNRESET')
    })
    t.after(fetch.restore)

    await assert.rejects(() => lookupRecording(ID), { name: 'UnavailableError' })
})

test('a failed request does not stall later ones', async (t) => {
    let call = 0
    const fetch = stubFetch(() => {
        call += 1
        if (call === 1) throw new Error('ECONNRESET')
        return response(recording())
    })
    t.after(fetch.restore)

    await assert.rejects(() => lookupRecording(ID))
    assert.equal((await lookupRecording(ID)).mbRecordingId, ID)
})

//! Deadlines
test('sends a deadline with every request', async (t) => {
    const fetch = stubFetch((url) => {
        if (url.includes('/isrc/'))
            return response({ recordings: [{ id: 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19' }] })
        return response(recording())
    })
    t.after(fetch.restore)

    await lookupRecording(ID)

    assert.ok(fetch.calls.length > 0)
    for (const call of fetch.calls) {
        assert.ok(call.options.signal instanceof AbortSignal)
    }
})

//! Fields Already In The Payload
// Each of these arrived in the recording lookup the app was already making.
test('asks for the credits, links and ISRCs in the same request', async (t) => {
    const fetch = stubFetch((url) => {
        if (url.includes('/isrc/'))
            return response({ recordings: [{ id: 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19' }] })
        return response(recording())
    })
    t.after(fetch.restore)

    await lookupRecording(ID)
    const lookup = fetch.calls.find((call) =>
        call.url.includes('/recording/f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19')
    )

    assert.ok(lookup)

    // one request, not four: MusicBrainz charges per call, not per byte
    assert.match(lookup.url, /artist-credits/)
    assert.match(lookup.url, /artist-rels/)
    assert.match(lookup.url, /url-rels/)
    assert.match(lookup.url, /isrcs/)
})

test('reads the note saying which recording this actually is', () => {
    // the field that answers the app's own best-effort matching caveat outright
    const live = extractRecording(recording({ disambiguation: 'live, Wembley 1986' }))

    assert.equal(live.disambiguation, 'live, Wembley 1986')
    assert.equal(extractRecording(recording()).disambiguation, null)
})

test('keeps the canonical length so it can be checked against Deezer', () => {
    assert.equal(extractRecording(recording({ length: 354_000 })).mbDurationMs, 354_000)
    assert.equal(extractRecording(recording({ length: undefined })).mbDurationMs, null)
})

test('collects the production credits by role', () => {
    const extracted = extractRecording(
        recording({
            relations: [
                { 'target-type': 'artist', type: 'producer', artist: { name: 'Roy Thomas Baker' } },
                { 'target-type': 'artist', type: 'recording engineer', artist: { name: 'Mike Stone' } },
                { 'target-type': 'url', type: 'wikidata', url: { resource: 'https://wikidata/Q1' } }
            ]
        })
    )

    assert.deepEqual(extracted.credits, [
        { name: 'Roy Thomas Baker', role: 'producer' },
        { name: 'Mike Stone', role: 'recording engineer' }
    ])
})

test('keeps the links that lead somewhere, and drops the rest', () => {
    const extracted = extractRecording(
        recording({
            relations: [
                { 'target-type': 'url', type: 'wikidata', url: { resource: 'https://wikidata/Q1' } },
                { 'target-type': 'url', type: 'discogs', url: { resource: 'https://discogs/1' } },
                { 'target-type': 'url', type: 'streaming', url: { resource: 'https://somewhere/1' } }
            ]
        })
    )

    assert.equal(extracted.links.wikidata, 'https://wikidata/Q1')
    assert.equal(extracted.links.discogs, 'https://discogs/1')
    assert.equal(extracted.links.streaming, undefined)
})

test('reads artists as identities rather than a joined string', () => {
    const extracted = extractRecording(
        recording({
            'artist-credit': [
                { artist: { id: mbid('queen-artist'), name: 'Queen' } },
                { artist: { id: 'x', name: 'Guest' } }
            ]
        })
    )

    assert.deepEqual(extracted.mbArtists, [
        { name: 'Queen', id: mbid('queen-artist') },
        { name: 'Guest', id: null }
    ])
})

test('keeps every ISRC, not only the one Deezer served', () => {
    // a remaster and its original share a code, so the set says more than one
    const extracted = extractRecording(recording({ isrcs: ['GBUM71029604', 'GBUM71105604'] }))

    assert.deepEqual(extracted.mbIsrcs, ['GBUM71029604', 'GBUM71105604'])
})

test('builds the cover art URL from an id it already has', () => {
    const extracted = extractRecording(
        recording({
            releases: [
                {
                    'release-group': {
                        id: '0c4e8b31-96af-4f2d-b5c7-1e93a6d20f84',
                        'primary-type': 'Album',
                        'first-release-date': '1975-11-21'
                    }
                }
            ]
        })
    )

    assert.equal(
        extracted.coverArtUrl,
        'https://coverartarchive.org/release-group/0c4e8b31-96af-4f2d-b5c7-1e93a6d20f84/front'
    )
})

test('returns the new fields empty rather than absent when there is no recording', () => {
    const empty = extractRecording(null)

    assert.equal(empty.disambiguation, null)
    assert.equal(empty.mbDurationMs, null)
    assert.equal(empty.coverArtUrl, null)
    assert.deepEqual(empty.credits, [])
    assert.deepEqual(empty.links, {})
    assert.deepEqual(empty.mbIsrcs, [])
    assert.deepEqual(empty.mbArtists, [])
})

//! Throttling
// MusicBrainz answers a throttled request with 503 and a "server is busy" body
// rather than a 429, so it arrives looking exactly like an outage.
const LOOKUP = `https://musicbrainz.org/ws/2/recording/${ID}`
const busy = (headers = {}) => response({ error: 'busy' }, { status: 503, headers })

test('outlasts a long run of refusals instead of losing the recording', async (t) => {
    const fetch = stubFetch((_url, _options, index) => (index < 20 ? busy() : response(recording())))
    t.after(fetch.restore)

    const body = await request(LOOKUP)

    assert.equal(fetch.calls.length, 21)
    assert.equal(body?.id, 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19')
})

test('waits as long as it is told to before asking for anything else', async (t) => {
    const fetch = stubFetch((_url, _options, index) =>
        index === 0 ? busy({ 'Retry-After': '3' }) : response(recording())
    )
    t.after(fetch.restore)

    await Promise.all([request(LOOKUP), request(LOOKUP)])

    assert.equal(fetch.calls.length, 3)
    assert.ok(fetch.calls[2].at - fetch.calls[0].at >= 2900)
})

test('gives up on a service that refuses everybody, for the rest of the run', async (t) => {
    let down = true
    const fetch = stubFetch(() => (down ? busy() : response(recording())))
    t.after(fetch.restore)
    t.after(startRun)

    const results = await Promise.allSettled(Array.from({ length: 30 }, () => request(LOOKUP)))

    assert.ok(results.every(({ status }) => status === 'rejected'))
    const { length } = fetch.calls
    assert.ok(length >= 60 && length <= 63, String(length))

    // A song that gets there later does not sit through the outage again.
    await assert.rejects(request(LOOKUP), { name: 'UnavailableError' })
    assert.equal(fetch.calls.length, length)

    // Trying again is a new run, and worth something.
    startRun()
    down = false
    assert.ok(await request(LOOKUP))
})

test('stops waiting as soon as the run is stopped', async (t) => {
    const controller = new AbortController()
    const fetch = stubFetch(() => {
        setTimeout(() => controller.abort(), 20)
        return busy({ 'Retry-After': '10' })
    })
    t.after(fetch.restore)

    await assert.rejects(() => request(LOOKUP, controller.signal))
    assert.equal(fetch.calls.length, 1)
    assert.ok(Date.now() - fetch.calls[0].at < 1000)
})

test('does not retry an ordinary failure, which will not clear by waiting', async (t) => {
    const fetch = stubFetch(() => response({}, { status: 404 }))
    t.after(fetch.restore)

    assert.equal(
        await request('https://musicbrainz.org/ws/2/recording/f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19'),
        null
    )
    assert.equal(fetch.calls.length, 1)
})

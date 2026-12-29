// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import { deezerAlbum, deezerHit, deezerTrack } from '../helpers.js'

//! Why
// Stand-ins for every service, so the whole app can be driven without a network
// connection and without telling anybody what is being looked up. Anything not
// answered here throws, which is how a request nobody planned for shows up.

interface Song {
    title: string
    artist: string
    bpm: number
    key: number
    mode: 0 | 1
    energy: number
}

export const SONGS: Song[] = [
    { title: 'Amber Static', artist: 'The Halyards', bpm: 120, key: 9, mode: 0, energy: 0.8 },
    { title: 'Borrowed Light', artist: 'Mira Voss', bpm: 122, key: 4, mode: 0, energy: 0.6 },
    { title: 'Cold Harbour', artist: 'Northing', bpm: 61, key: 0, mode: 1, energy: 0.2 },
    { title: 'Dust & Diesel', artist: 'Mira Voss', bpm: 174, key: 6, mode: 1, energy: 0.95 }
]

const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
const isrc = (index: number) => `TEST0${String(index).padStart(7, '0')}`
const hash = (index: number) => index.toString(16).padStart(32, '0')

// A real, if very small, picture.
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
)

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export interface FakeServices {
    calls: string[]
    // Set to make MusicBrainz turn every request away, as it does under load.
    musicbrainzBusy: boolean
    // Set to make every request fail the way a missing connection does.
    offline: boolean
    // Set to make Deezer find nothing, whatever is asked.
    nothingFound: boolean
}

export function installFakeServices(): FakeServices {
    const state: FakeServices = {
        calls: [],
        musicbrainzBusy: false,
        offline: false,
        nothingFound: false
    }

    globalThis.fetch = async (input, options) => {
        const url = new URL(String(input))
        state.calls.push(url.href)
        if (state.offline) throw new TypeError('fetch failed')

        switch (url.hostname) {
            case 'api.deezer.com':
                return json(state.nothingFound ? { data: [] } : deezer(url))
            case 'cdn-images.dzcdn.net':
                return new Response(PNG, { headers: { 'Content-Type': 'image/png' } })
            case 'api.reccobeats.com':
                return json({ content: ids(url, 'ids', ',').map(features) })
            case 'musicbrainz.org':
                return state.musicbrainzBusy ? json({ error: 'busy' }, 503) : json(musicbrainz(url))
            case 'acousticbrainz.org':
                return json({})
            case 'api.listenbrainz.org': {
                const { recording_mbids: wanted } = JSON.parse(String(options?.body))
                return json(
                    wanted.map((id: string) => ({
                        recording_mbid: id,
                        total_listen_count: 1200,
                        total_user_count: 90
                    }))
                )
            }
            default:
                throw new Error(`No stand-in for ${url.hostname}`)
        }
    }
    return state
}

const ids = (url: URL, name: string, separator: string) =>
    (url.searchParams.get(name) ?? '').split(separator).filter(Boolean)

function track(index: number, make: typeof deezerHit) {
    const { title, artist } = SONGS[index]
    return make({
        id: index + 1,
        title,
        isrc: isrc(index),
        link: `https://www.deezer.com/track/${index + 1}`,
        artist: { id: index + 1, name: artist },
        contributors: [{ id: index + 1, name: artist, role: 'Main' }],
        album: {
            id: index + 1,
            title: `${title} LP`,
            cover_big: `https://cdn-images.dzcdn.net/images/cover/${hash(index)}/500x500-000000-80-0-0.jpg`
        }
    })
}

function deezer(url: URL): unknown {
    const [, kind, id] = url.pathname.split('/')
    if (kind === 'search') {
        const query = (url.searchParams.get('q') ?? '').toLowerCase()
        const index = SONGS.findIndex(({ title }) => query.includes(title.toLowerCase()))
        return { data: index === -1 ? [] : [track(index, deezerHit)] }
    }
    const index = Number(id) - 1
    if (kind === 'track') return { ...track(index, deezerTrack), bpm: 0 }
    return deezerAlbum({ id: index + 1, title: `${SONGS[index].title} LP` })
}

function features(code: string) {
    const { bpm, key, mode, energy } = SONGS[Number(code.slice(5))]
    return { isrc: code, tempo: bpm, key, mode, energy, danceability: 0.5, valence: 0.7, loudness: -7 }
}

function musicbrainz(url: URL): unknown {
    const query = url.searchParams.get('query')
    if (query) {
        const codes = query.match(/TEST0\d{7}/g) ?? []
        return {
            recordings: codes.map((code) => ({ id: uuid(Number(code.slice(5))), isrcs: [code] }))
        }
    }
    const id = url.pathname.split('/').pop()!
    return {
        id,
        length: 354000,
        'first-release-date': '1994-05-01',
        genres: [{ name: 'dream pop', count: 4 }],
        relations: [
            {
                'target-type': 'url',
                type: 'wikidata',
                url: { resource: 'https://www.wikidata.org/wiki/Q1' }
            },
            {
                'target-type': 'url',
                type: 'discogs',
                url: { resource: 'https://discogs.com.example.net/1' }
            }
        ]
    }
}

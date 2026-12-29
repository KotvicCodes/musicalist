// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { SongRow, Artist } from '../src/types.js'
import type { DeezerTrack, DeezerAlbum } from '../src/api/types.js'
import { emptyAudioFeatures } from '../src/api/reccobeats.js'

type FetchCall = { url: string; options: RequestInit; at: number }

//! Fake Responses
// Minimal stand-in for the parts of the fetch Response the code touches.
function response(
    body: unknown,
    { status = 200, headers = {} }: { status?: number; headers?: Record<string, string> } = {}
): Response {
    const lower: Record<string, string> = {}
    for (const [key, value] of Object.entries(headers)) lower[key.toLowerCase()] = value

    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (name: string) => lower[String(name).toLowerCase()] ?? null },
        json: async () => body
    } as Response
}

//! Fetch Stub
// Installs a queue of handlers over globalThis.fetch and records every call.
// Returns the recorder plus a restore function for test teardown.
function stubFetch(
    handler: (url: string, options: RequestInit, index: number) => Response | Promise<Response>
) {
    const original = globalThis.fetch
    const calls: FetchCall[] = []

    globalThis.fetch = async (url, options = {}) => {
        calls.push({ url: String(url), options, at: Date.now() })
        return handler(String(url), options, calls.length - 1)
    }

    return {
        calls,
        restore: () => {
            globalThis.fetch = original
        }
    }
}

//! Hanging Fetch Stub
// A server that accepts the connection and then says nothing, which is the case
// no status code and no thrown error can describe. Rejects with the signal's own
// reason once the deadline fires, exactly as the real fetch does.
//
// The ceiling is not a second deadline to test against, it is the thing keeping
// Node's event loop alive. A real pending request holds an open socket;
// AbortSignal.timeout's own timer is unref'd and holds nothing, so without a
// handle here the loop drains and the runner cancels the test before the very
// deadline it is meant to be proving ever fires. It is set far past any deadline
// under test, so reaching it means no deadline was attached at all.
const NEVER_ANSWERED_CEILING_MS = 5000

function stubHangingFetch() {
    const original = globalThis.fetch
    const calls: FetchCall[] = []

    globalThis.fetch = async (url, options = {}) => {
        calls.push({ url: String(url), options, at: Date.now() })
        return new Promise((_resolve, reject) => {
            const ceiling = setTimeout(
                () => reject(new Error('no deadline ever fired on this request')),
                NEVER_ANSWERED_CEILING_MS
            )
            const fail = (reason: unknown) => {
                clearTimeout(ceiling)
                reject(reason)
            }

            const { signal } = options
            if (!signal) return
            // The throttle can hold a request back longer than its own deadline,
            // in which case the signal is already spent by the time fetch sees
            // it. Real fetch rejects straight away rather than waiting for an
            // abort event that has already been and gone.
            if (signal.aborted) return fail(signal.reason)
            signal.addEventListener('abort', () => fail(signal.reason), { once: true })
        })
    }

    return {
        calls,
        restore: () => {
            globalThis.fetch = original
        }
    }
}

//! Fixtures

// What GET /search returns per hit: no bpm, no release date, one artist only.
function deezerHit(overrides: Partial<DeezerTrack> = {}) {
    return {
        id: 42,
        title: 'Bohemian Rhapsody',
        isrc: 'GBUM71029604',
        link: 'https://www.deezer.com/track/42',
        duration: 354,
        explicit_lyrics: false,
        artist: { id: 1, name: 'Queen', link: 'https://www.deezer.com/artist/1' },
        album: {
            id: 7,
            title: 'A Night at the Opera',
            cover_medium: 'https://img/medium.jpg',
            cover_big: 'https://img/big.jpg'
        },
        ...overrides
    }
}

// What GET /track/{id} adds on top: tempo, the served release date, positions
// and the full credit list.
function deezerTrack(overrides: Partial<DeezerTrack> = {}) {
    return {
        ...deezerHit(),
        release_date: '2011-01-01',
        track_position: 11,
        disk_number: 1,
        bpm: 143.9,
        rank: 892_145,
        gain: -8.2,
        preview: 'https://cdn.deezer.com/preview/42.mp3',
        explicit_content_lyrics: 0,
        contributors: [{ id: 1, name: 'Queen', link: 'https://www.deezer.com/artist/1', role: 'Main' }],
        ...overrides
    }
}

function deezerAlbum(overrides: Partial<DeezerAlbum> = {}) {
    return {
        id: 7,
        title: 'A Night at the Opera',
        record_type: 'album',
        nb_tracks: 12,
        label: 'EMI',
        upc: '0602527664972',
        release_date: '2011-01-01',
        genres: { data: [{ id: 152, name: 'Rock' }] },
        cover_big: 'https://img/big.jpg',
        ...overrides
    }
}

function songRow(
    overrides: Omit<Partial<SongRow>, 'artists'> & {
        artists?: (Pick<Artist, 'name'> & Partial<Artist>)[]
    } = {}
): SongRow {
    const row: SongRow = {
        ...emptyAudioFeatures(),
        bpmSource: null,
        danceabilitySource: null,
        camelotKey: null,
        keySource: null,
        archiveKey: null,
        incomplete: false,
        matchScore: null,
        matchConfidence: null,
        error: null,
        explicitLyrics: null,
        popularity: null,
        gainDb: null,
        previewUrl: null,
        label: null,
        upc: null,
        disambiguation: null,
        mbDurationMs: null,
        isVideo: null,
        mbArtists: [],
        credits: [],
        links: {},
        mbIsrcs: [],
        coverArtUrl: null,
        durationGapMs: null,
        durationDisagrees: null,
        listenCount: null,
        listenerCount: null,
        musicalKey: null,
        keyStrength: null,
        archiveBpm: null,
        loudness: null,
        dynamicComplexity: null,
        beatsCount: null,
        archiveDanceability: null,
        moodHappy: null,
        moodSad: null,
        moodAggressive: null,
        moodRelaxed: null,
        moodParty: null,
        moodAcoustic: null,
        moodElectronic: null,
        instrumental: null,
        timbreBright: null,
        tonal: null,
        moodCluster: null,
        query: 'Bohemian Rhapsody',
        found: true,
        title: 'Bohemian Rhapsody',
        author: 'Queen',
        album: 'A Night at the Opera',
        albumType: 'album',
        albumTotalTracks: 12,
        releaseDate: ['2011-01-01'],
        releaseDatePrecision: 'day',
        originalReleaseDate: '1975-11-21',
        releaseType: 'Album',
        releaseSecondaryTypes: [],
        durationMs: 354000,
        bpm: 143.9,
        explicit: false,
        trackNumber: 11,
        discNumber: 1,
        isrc: 'GBUM71029604',
        deezerUrl: 'https://www.deezer.com/track/42',
        coverArt: 'https://img/big.jpg',
        deezerGenres: ['Rock'],
        wikiGenres: ['rock', 'hard rock'],
        genreWeights: [
            { name: 'rock', count: 13 },
            { name: 'hard rock', count: 9 }
        ],
        tags: ['album rock'],
        mbRecordingId: 'f6d2c1a4-7b3e-4c58-9a01-2d5e8b7c4a19',
        ...overrides,
        artists: (
            overrides.artists ?? [{ name: 'Queen', id: 1, url: 'https://www.deezer.com/artist/1' }]
        ).map((artist) => ({ id: null, url: null, role: null, ...artist }))
    }
    return row
}

export { response, stubFetch, stubHangingFetch, deezerHit, deezerTrack, deezerAlbum, songRow }

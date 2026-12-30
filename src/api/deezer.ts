// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { DeezerAlbum, DeezerTrack } from './types.js'
import type { Artist, FailureKind, MatchedTrack, Track } from '../types.js'

//! Import
import { pickBestHit } from '../match.js'
import { createLimiter, sleep } from './limiter.js'

//! Constants
const API_BASE = 'https://api.deezer.com'

// Enough candidates for the scorer to have a real choice, and few enough that
// the response stays small. Only the winner costs a follow-up call, so this is
// free in requests.
const SEARCH_LIMIT = 5

// Deezer's public API needs no key and allows 50 requests per 5 seconds per IP.
// A 110 ms gap works out to about 45 in any 5 second window, which keeps a long
// list comfortably under the ceiling instead of riding it.
const MIN_GAP_MS = 110
const MAX_IN_FLIGHT = 12

// A search puts a song on screen, its detail fills the row in and the album is a
// bonus, so a long list shows every song before it completes any of them.
const PRIORITY = { search: 0, track: 1, album: 2 }

// Quota rejections are transient, so back off and try again before giving up.
const MAX_ATTEMPTS = 3
const QUOTA_WAIT_MS = 5000

// Deezer answers every request with HTTP 200 and reports failures in the body.
// 4 is the quota rejection; 800 means the id simply does not exist.
const QUOTA_CODE = 4
const NO_DATA_CODE = 800

// Deezer uses this for "release date unknown" rather than omitting the field.
const NULL_DATE = '0000-00-00'

// The boolean `explicit_lyrics` folds "nobody has said" into "no". This is the
// field that keeps them apart, so an unrated track stops counting as clean.
const EXPLICIT_CONTENT: Record<number, string> = {
    0: 'clean',
    1: 'explicit',
    2: 'unknown',
    3: 'edited',
    4: 'partially explicit',
    5: 'partially unknown',
    6: 'unrated',
    7: 'partially unrated'
}

// Node's fetch has no timeout of its own, so a socket that opens and then goes
// quiet never settles. That would wedge the queue below forever and leave the
// run with no exit but quitting the app. A timeout fails only its own song
// rather than the run, because one slow answer is not a dead connection; a
// genuinely dead one is what the Stop button is for.
const REQUEST_TIMEOUT_MS = 15000

//! Errors
// `kind` lets callers tell a dead connection apart from one bad song without
// ever echoing a response body to the screen.
class DeezerError extends Error {
    kind: FailureKind
    status: number | null
    constructor(
        message: string,
        { kind = 'http', status = null }: { kind?: FailureKind; status?: number | null } = {}
    ) {
        super(message)
        this.name = 'DeezerError'
        this.kind = kind
        this.status = status
    }
}

//! Helpers
// An aborted fetch and an aborted body read both surface as the signal's own
// reason, so the two call sites ask the same question.
function isTimeout(err: unknown): boolean {
    return (
        !!err &&
        typeof err === 'object' &&
        'name' in err &&
        (err.name === 'TimeoutError' || err.name === 'AbortError')
    )
}

//! Throttle
// A private limiter, deliberately not shared with MusicBrainz: the two services
// have very different budgets and pacing one to the other would waste both.
const limiter = createLimiter(MIN_GAP_MS, MAX_IN_FLIGHT)

//! Request
// Returns the parsed body, or null when Deezer knows nothing about the id.
// Anything else throws, so the caller can decide whether to fail the song or
// the whole run.
// `quotaWaitMs` and `timeoutMs` are overridable only so the retry and timeout
// paths can be tested without sleeping through a real quota window or a real
// deadline; nothing in the app passes either.
async function request<T = DeezerTrack>(
    path: string,
    {
        attempt = 1,
        quotaWaitMs = QUOTA_WAIT_MS,
        timeoutMs = REQUEST_TIMEOUT_MS,
        priority = PRIORITY.search,
        signal
    }: {
        attempt?: number
        quotaWaitMs?: number
        timeoutMs?: number
        priority?: number
        signal?: AbortSignal
    } = {}
): Promise<T | null> {
    const send = async () => {
        // Two things may end this call: the run being stopped, and the deadline
        // running out. Combining them means a request already in flight when
        // Stop is pressed drops immediately, rather than the run waiting out
        // whatever it was in the middle of.
        const deadline = AbortSignal.timeout(timeoutMs)
        const combined = signal ? AbortSignal.any([signal, deadline]) : deadline

        let response
        try {
            response = await fetch(`${API_BASE}${path}`, { signal: combined })
        } catch (err) {
            if (isTimeout(err)) {
                throw new DeezerError('Deezer did not answer in time.', { kind: 'timeout' })
            }
            throw new DeezerError('Could not reach Deezer. Check your internet connection.', {
                kind: 'network'
            })
        }

        if (!response.ok) {
            throw new DeezerError(`Deezer returned ${response.status}.`, {
                status: response.status
            })
        }

        // The signal covers the body stream too, so a response that starts and
        // then stalls mid-download lands here rather than hanging.
        try {
            return (await response.json()) as T & { error?: { code?: number; type?: string } }
        } catch (err) {
            if (isTimeout(err)) {
                throw new DeezerError('Deezer did not answer in time.', { kind: 'timeout' })
            }
            throw new DeezerError('Deezer sent a response this app could not read.')
        }
    }
    const body = await limiter.run(send, { priority, signal })

    // Errors arrive as a normal 200 with an `error` object in the body, so the
    // status code alone would happily let a failure through as a match.
    const error = body && body.error
    if (!error) return body

    if (error.code === NO_DATA_CODE) return null

    if (error.code === QUOTA_CODE) {
        if (attempt >= MAX_ATTEMPTS) {
            throw new DeezerError('Deezer is rate limiting this app. Try again in a minute.', {
                kind: 'rate-limit'
            })
        }
        // No point sitting out a five second quota window for a run that has
        // already been stopped.
        if (signal && signal.aborted) {
            throw new DeezerError('The run was stopped.', { kind: 'cancelled' })
        }

        // The quota is shared by every request, so the others wait as well
        // rather than spending their own attempts on certain rejections.
        limiter.pause(quotaWaitMs)
        await sleep(quotaWaitMs, signal)
        if (signal && signal.aborted) {
            throw new DeezerError('The run was stopped.', { kind: 'cancelled' })
        }
        return request<T>(path, { attempt: attempt + 1, quotaWaitMs, timeoutMs, priority, signal })
    }

    throw new DeezerError(`Deezer rejected the request (${error.type || 'error'}).`)
}

//! Field Helpers
function cleanDate(value: string | undefined): string | null {
    return value && value !== NULL_DATE ? value : null
}

// The track detail carries a `contributors` list covering features and
// collaborations; the leaner search result only has a single `artist`. One
// artist can appear twice under two roles, so dedupe on the way through and
// keep the first role, which is the primary credit.
function creditedArtists(track: DeezerTrack): Artist[] {
    const source =
        Array.isArray(track.contributors) && track.contributors.length
            ? track.contributors
            : track.artist
              ? [track.artist]
              : []

    const seen = new Set()
    const artists = []
    for (const artist of source) {
        if (!artist || !artist.name) continue
        const key = artist.id ?? artist.name
        if (seen.has(key)) continue
        seen.add(key)
        artists.push({
            name: artist.name,
            id: artist.id ?? null,
            url: artist.link || null,
            // Main or Featured. Read but previously discarded, which left the
            // app unable to tell a lead artist from a guest.
            role: artist.role || null
        })
    }
    return artists
}

//! Mapping
// Folds a track (search hit or full detail) and its album into a row. Both
// halves are optional: the album call is a bonus and the search hit alone is
// still a usable result, so every field degrades to null rather than throwing.
function mapTrack(track: DeezerTrack, album?: DeezerAlbum | null): Track
function mapTrack(track: null, album?: DeezerAlbum | null): null
function mapTrack(track: DeezerTrack | null, album?: DeezerAlbum | null): Track | null {
    if (!track) return null

    const stub = track.album || {}
    const detail = album || {}
    const artists = creditedArtists(track)
    const released = cleanDate(track.release_date || detail.release_date)

    return {
        title: track.title || null,
        author: artists.length ? artists.map((artist) => artist.name).join(', ') : null,
        artists,
        album: stub.title || detail.title || null,
        albumType: detail.record_type || null,
        albumTotalTracks: typeof detail.nb_tracks === 'number' ? detail.nb_tracks : null,
        releaseDate: released ? [released] : [],
        // Deezer only ever publishes whole dates, so precision is fixed
        releaseDatePrecision: released ? 'day' : null,
        durationMs: typeof track.duration === 'number' ? track.duration * 1000 : null,
        explicit: typeof track.explicit_lyrics === 'boolean' ? track.explicit_lyrics : null,
        trackNumber: typeof track.track_position === 'number' ? track.track_position : null,
        discNumber: typeof track.disk_number === 'number' ? track.disk_number : null,
        // Deezer's four-value rating, where the boolean above cannot tell an
        // unrated track apart from a clean one.
        explicitLyrics:
            (track.explicit_content_lyrics === undefined
                ? null
                : EXPLICIT_CONTENT[track.explicit_content_lyrics]) || null,
        isrc: track.isrc || null,
        deezerUrl: track.link || null,
        // 0 is Deezer's "not analysed", not a track that stands still
        bpm: typeof track.bpm === 'number' && track.bpm > 0 ? track.bpm : null,
        // Deezer's own popularity score, 0 to 1,000,000. The only axis in the
        // app that says how widely known a song is rather than what it sounds
        // like, which is what separates a deep cut from a single.
        popularity: typeof track.rank === 'number' ? track.rank : null,
        // ReplayGain in decibels, so negative, and larger negatives mean a
        // louder master. This is measured rather than classified, which makes
        // it the one honest answer to the energy question AcousticBrainz
        // cannot answer, and across a list it reads as loudness war era.
        gainDb: typeof track.gain === 'number' ? track.gain : null,
        previewUrl: track.preview || null,
        // The label that put the record out. Absent from the app until now, and
        // label concentration is one of the more telling things about a list.
        label: detail.label || null,
        upc: detail.upc || null,
        deezerGenres: Array.isArray(detail.genres?.data)
            ? detail.genres.data
                  .map((genre) => genre && genre.name)
                  .filter((name): name is string => typeof name === 'string' && !!name)
            : [],
        coverArt: stub.cover_big || stub.cover_medium || detail.cover_big || detail.cover || null
    }
}

//! Client
// One client per run. Albums are cached on the instance because a list often
// draws several songs from the same record, and that is a call each time. The
// promise is what is cached, so songs asking at the same moment share one call.
function createClient() {
    const albumCache = new Map<number, Promise<DeezerAlbum | null>>()

    function getAlbum(id: number | null, signal?: AbortSignal): Promise<DeezerAlbum | null> {
        if (!id) return Promise.resolve(null)

        let album = albumCache.get(id)
        if (!album) {
            // Genres and the album type are enrichment, not the point of the
            // row, so a failure here must not cost the song.
            album = request<DeezerAlbum>(`/album/${encodeURIComponent(id)}`, {
                priority: PRIORITY.album,
                signal
            }).catch(() => null)
            albumCache.set(id, album)
        }
        return album
    }

    return {
        // One request. Returns the best candidate, or null when nothing Deezer
        // offered is a credible answer to the query.
        async find(query: string, { signal }: { signal?: AbortSignal } = {}): Promise<Match | null> {
            const params = new URLSearchParams({ q: query, limit: String(SEARCH_LIMIT) })
            const found = await request<{ data?: DeezerTrack[] }>(`/search?${params}`, { signal })

            const items = found && Array.isArray(found.data) ? found.data : []

            // Deezer ranks by its own relevance and never says how close the
            // top hit actually was, so the candidates are scored against what
            // was asked for. Only the winner costs a detail call, so asking for
            // several hits does not cost a request.
            const best = pickBestHit(query, items)
            if (!best) return null

            return {
                hit: best.hit,
                track: {
                    ...mapTrack(best.hit),
                    matchScore: best.score,
                    matchConfidence: best.confidence
                }
            }
        },

        // The search payload omits bpm, the release date and the full credits,
        // so this is what makes the row worth having. If the detail comes back
        // empty the search hit still stands on its own.
        async complete(match: Match, { signal }: { signal?: AbortSignal } = {}): Promise<MatchedTrack> {
            const detail =
                (await request(`/track/${encodeURIComponent(String(match.hit.id))}`, {
                    priority: PRIORITY.track,
                    signal
                })) || match.hit
            const album = await getAlbum(detail.album?.id || match.hit.album?.id || null, signal)

            return { ...match.track, ...mapTrack(detail, album) }
        }
    }
}

export interface Match {
    hit: DeezerTrack
    track: MatchedTrack
}

//! Export
export { createClient, mapTrack, request, DeezerError }

// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Recording, Relation, Release, ReleaseGroup, WeightedName } from './types.js'
import type { Credit, Enrichment, NamedCount } from '../types.js'
import { createLimiter } from './limiter.js'

//! Constants
const API_BASE = 'https://musicbrainz.org/ws/2'

// MusicBrainz asks for a descriptive User-Agent and blocks IPs that exceed one
// request per second. The extra 100 ms is deliberate headroom, not a guess.
// The version is read rather than written out so it cannot drift out of date
// and start misreporting which build is calling.
import { version } from '../../package.json'
const USER_AGENT = `Musicalist/${version} ( https://github.com/KotvicCodes/Musicalist )`
const MIN_GAP_MS = 1100
const MAX_IN_FLIGHT = 3

// Node's fetch never times out on its own, and a stalled request here would hold
// the queue below shut for every remaining song. A song without genres is still
// a useful row, so the caller keeps it and marks it incomplete.
const REQUEST_TIMEOUT_MS = 15000

// MusicBrainz signals throttling with 503 and a "server is currently busy" body
// rather than the 429 you would expect, so it arrives looking like an outage.
// Treating it as one costs the row every genre, the original date and the
// recording id, and the id is the key AcousticBrainz and ListenBrainz are
// looked up by, so one throttled request quietly empties most of the row. The
// gap above is meant to stay under the limit, but a shared address or a second
// client on the same machine can still trip it, so it is worth waiting out.
const BUSY_STATUS = 503
//
// The limit is often global rather than ours: under load MusicBrainz turns away
// most requests from everybody and asks each to come back in a second or two.
// Counting attempts per request then loses songs, or a whole batch of codes, to
// bad luck. What matters is whether the service answers anybody, so requests keep
// trying, never faster than the gap above, until this many in a row were refused
// across all of them.
const MAX_REFUSALS = 60

const MAX_BUSY_WAIT_MS = 10_000

// How many ISRCs go into one search. Each can match several recordings and one
// page holds 100, so this leaves four apiece before anything is cut off.
const ISRC_BATCH_SIZE = 25
const SEARCH_PAGE_SIZE = 100

// Resolving a batch unlocks every song in it, so it goes ahead of the lookups
// that complete one song each.
const PRIORITY = { resolve: 0, lookup: 1 }

// A recording lookup with these includes returns genres, tags and the parent
// release groups in a single response, so no follow-up call is needed.
//
// MusicBrainz charges per request rather than per byte, so the four added here
// ride along on a call already being made and cost nothing in throttle time:
// artist-credits gives artists as identities rather than a joined string,
// artist-rels gives the production credits, url-rels gives the links out, and
// isrcs gives every code for the recording rather than only the one Deezer
// served, which matters because a remaster shares its original's ISRC.
const RECORDING_INC = 'genres+tags+releases+release-groups+artist-credits+artist-rels+url-rels+isrcs'

// How many genres and tags to keep once sorted by community vote count.
const MAX_GENRES = 8
const MAX_TAGS = 8

// Production credits run long on well documented recordings, and past the first
// handful they are session players rather than anything a summary would use.
const MAX_CREDITS = 10

// The links that lead somewhere a person would actually want to go. The rest
// are streaming URLs for services this app does not touch.
const LINK_TYPES = new Set(['wikidata', 'discogs', 'allmusic', 'secondhandsongs'])

// Constructible from the release group id already in hand, so the canonical
// artwork for the original release costs no request at all. Deezer's cover is
// whichever reissue it happened to serve.
const COVER_ART_BASE = 'https://coverartarchive.org/release-group'

//! Identifiers
// Every id MusicBrainz hands back is a UUID, and three of them go on to build a
// URL: the recording id picked out of a search, the same id once the lookup
// returns it, and the release group id the cover art URL is constructed from.
// Only the ISRC path encoded what it interpolated, so a response that put
// something else in one of those fields could reach a path this app never meant
// to request, or truncate the query string with a `?` and empty the row.
//
// Encoding each site would stop the traversal but still let a value that is not
// an id through. The shape is the real question, and it is asked once here
// rather than trusted at three call sites.
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// The shape of a recording code, checked for the same reason before it is put
// into a search expression.
const ISRC = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/

function asMbid(value: unknown): string | null {
    return typeof value === 'string' && MBID.test(value) ? value : null
}

//! Throttle
// Every request goes through one limiter, so calls stay spaced regardless of how
// many songs are in flight.
const limiter = createLimiter(MIN_GAP_MS, MAX_IN_FLIGHT)

//! Request
// "MusicBrainz has nothing" and "MusicBrainz did not answer" look the same on a
// row but mean different things: only the second is worth trying again. The first
// is null, the second throws this.
class UnavailableError extends Error {
    constructor() {
        super('MusicBrainz did not answer.')
        this.name = 'UnavailableError'
    }
}

let refusals = 0

// Ends every waiting request at once when the service is given up on, and turns
// away the ones that follow, so the rest of a long list does not sit through the
// same outage again.
let outage = new AbortController()

// Each run gives the service a new chance.
function startRun(): void {
    refusals = 0
    outage = new AbortController()
}

async function request<T = Recording>(
    url: string,
    signal?: AbortSignal,
    { priority = PRIORITY.lookup } = {}
): Promise<T | null> {
    const ends = signal ? AbortSignal.any([signal, outage.signal]) : outage.signal

    while (!ends.aborted) {
        const result = await limiter
            .run(
                async () => {
                    // The run's own signal and this request's deadline both have
                    // to be able to end the call, so they are combined into one.
                    const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
                    const response = await fetch(url, {
                        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
                        signal: AbortSignal.any([ends, deadline])
                    })

                    if (response.status === BUSY_STATUS) {
                        const seconds = Number(response.headers.get('retry-after')) || 0
                        return { waitMs: Math.min(seconds * 1000, MAX_BUSY_WAIT_MS) }
                    }
                    if (response.status >= 500) throw new UnavailableError()
                    return { body: response.ok ? ((await response.json()) as T) : null }
                },
                { priority, signal: ends }
            )
            .catch(() => {
                throw new UnavailableError()
            })

        if (result.waitMs === undefined) {
            refusals = 0
            return result.body
        }

        // Everything waits, not just this request: the refusal was about the
        // service, and asking about another song would get the same answer.
        limiter.pause(result.waitMs)
        refusals += 1
        if (refusals >= MAX_REFUSALS) outage.abort()
    }
    throw new UnavailableError()
}

//! Sorting
// Genres and tags both carry a community vote `count`; the most agreed-upon
// ones first, alphabetical as a tiebreak so output is stable.
function byCountThenName(a: WeightedName, b: WeightedName): number {
    const diff = (b.count || 0) - (a.count || 0)
    return diff !== 0 ? diff : String(a.name).localeCompare(String(b.name))
}

function rankNamed(list: (WeightedName | null)[] | undefined, limit: number): NamedCount[] {
    if (!Array.isArray(list)) return []
    return list
        .filter((entry): entry is WeightedName & { name: string } => !!entry?.name)
        .slice()
        .sort(byCountThenName)
        .slice(0, limit)
        .map((entry) => ({ name: entry.name, count: entry.count || 0 }))
}

//! Release Groups
// A popular song can hang off two dozen releases: reissues, compilations,
// live albums, soundtracks. Secondary types mark all of those as repackagings,
// so an original release always beats one even if it is dated later, and among
// equals the earliest wins. Album breaks a date tie against the single, since
// it is the more informative answer for a song that came out as both.
function isRepackaging(group: ReleaseGroup): boolean {
    return Array.isArray(group['secondary-types']) && group['secondary-types'].length > 0
}

function rankGroup(group: ReleaseGroup): [number, string, number] {
    return [
        isRepackaging(group) ? 1 : 0,
        group['first-release-date'] || '9999',
        group['primary-type'] === 'Album' ? 0 : 1
    ]
}

function canonicalReleaseGroup(releases: (Release | null)[] | null | undefined): ReleaseGroup | null {
    if (!Array.isArray(releases)) return null

    const groups = releases
        .map((release) => release && release?.['release-group'])
        .filter((group): group is ReleaseGroup => !!group)
    if (groups.length === 0) return null

    return groups.reduce((best, group) => {
        const [aRepack, aDate, aType] = rankGroup(group)
        const [bRepack, bDate, bType] = rankGroup(best)
        if (aRepack !== bRepack) return aRepack < bRepack ? group : best
        if (aDate !== bDate) return aDate < bDate ? group : best
        return aType < bType ? group : best
    })
}

//! Relations
// artist-rels and url-rels both land in the same `relations` array, told apart
// by target-type, so one pass over it serves both.

// The production side of a recording: producer, engineer, mixer, and the
// players credited by instrument. A dimension the app had nothing of, arriving
// in a response it was already paying for.
function productionCredits(relations: (Relation | null)[] | undefined): Credit[] {
    if (!Array.isArray(relations)) return []

    const seen = new Set()
    const credits = []
    for (const relation of relations) {
        if (!relation || relation['target-type'] !== 'artist') continue

        const artist = relation.artist
        if (!artist || !artist.name) continue

        const role = relation.type || 'credited'
        const key = `${artist.name}|${role}`
        if (seen.has(key)) continue

        seen.add(key)
        credits.push({ name: artist.name, role })
        if (credits.length >= MAX_CREDITS) break
    }
    return credits
}

function externalLinks(relations: (Relation | null)[] | undefined): Record<string, string> {
    const links: Record<string, string> = {}
    if (!Array.isArray(relations)) return links

    for (const relation of relations) {
        if (!relation || relation['target-type'] !== 'url') continue
        if (!relation.type || !LINK_TYPES.has(relation.type) || links[relation.type]) continue

        const resource = relation.url && relation.url.resource
        if (resource) links[relation.type] = resource
    }
    return links
}

// Artists as identities rather than a joined display string, so two spellings
// of one name stop counting as two artists.
function creditedArtists(artistCredit: Recording['artist-credit']): Enrichment['mbArtists'] {
    if (!Array.isArray(artistCredit)) return []

    return artistCredit
        .map((entry) => entry && entry.artist)
        .filter((artist): artist is { name: string; id?: string } => !!artist?.name)
        .map((artist) => ({ name: artist.name, id: asMbid(artist.id) }))
}

//! Extraction
// Turn a recording lookup into the MusicBrainz half of a song row.
function extractRecording(recording: Recording | null): Enrichment {
    const empty: Enrichment = {
        mbRecordingId: null,
        originalReleaseDate: null,
        releaseType: null,
        releaseSecondaryTypes: [],
        genreWeights: [],
        wikiGenres: [],
        tags: [],
        disambiguation: null,
        mbDurationMs: null,
        isVideo: null,
        mbArtists: [],
        credits: [],
        links: {},
        mbIsrcs: [],
        coverArtUrl: null
    }
    const recordingId = asMbid(recording && recording.id)
    if (!recordingId || !recording) return empty

    const group = canonicalReleaseGroup(recording.releases)
    const groupId = group ? asMbid(group.id) : null

    // Recording level genres are the most specific, but they are often empty
    // while the release group carries good data, so fall back to it.
    let genres = rankNamed(recording.genres, MAX_GENRES)
    if (genres.length === 0 && group) {
        genres = rankNamed(group.genres, MAX_GENRES)
    }

    let tags = rankNamed(recording.tags, MAX_TAGS)
    if (tags.length === 0 && group) {
        tags = rankNamed(group.tags, MAX_TAGS)
    }

    return {
        mbRecordingId: recordingId,
        originalReleaseDate:
            recording['first-release-date'] || (group ? group['first-release-date'] : null) || null,
        releaseType: group ? group['primary-type'] || null : null,
        releaseSecondaryTypes:
            group && Array.isArray(group['secondary-types']) ? group['secondary-types'] : [],
        genreWeights: genres,
        wikiGenres: genres.map((genre) => genre.name),
        tags: tags.map((tag) => tag.name),
        // MusicBrainz's own note on which recording this is: live, remix,
        // acoustic version, radio edit. The app warns that an ambiguous query
        // can land on a live take, and this is the field that says so outright.
        disambiguation: recording.disambiguation || null,
        // The canonical length, which is worth having next to Deezer's because
        // a wide gap between the two is a wrong match showing itself.
        mbDurationMs: typeof recording.length === 'number' ? recording.length : null,
        isVideo: recording.video === true,
        mbArtists: creditedArtists(recording['artist-credit']),
        credits: productionCredits(recording.relations),
        links: externalLinks(recording.relations),
        // Every code MusicBrainz holds, not only the one Deezer served. A
        // remaster and the pressing it was cut from share an ISRC, so the set
        // is more informative than the single code.
        mbIsrcs: Array.isArray(recording.isrcs) ? recording.isrcs : [],
        coverArtUrl: groupId ? `${COVER_ART_BASE}/${groupId}/front` : null
    }
}

//! Lucene Escaping
// Titles routinely contain quotes, colons and brackets, all of which are Lucene
// syntax in a MusicBrainz search query.
function escapeQuery(value: unknown): string {
    return String(value).replace(/([+\-!(){}[\]^"~*?:\\/]|&&|\|\|)/g, '\\$1')
}

// Deezer writes the edition into the title, "Wonderwall (Remastered 2014)", and
// MusicBrainz does not, so searching for the whole thing as a phrase finds
// nothing. Live takes and remixes are different recordings and keep their label.
const EDITION =
    /\s*(?:[([][^()[\]]*\b(?:remaster(?:ed)?|feat\.?|ft\.?|with|mono|stereo|deluxe|(?:album|single|original) version)\b[^()[\]]*[)\]]|-\s+[^-]*\bremaster(?:ed)?\b.*$)/giu

function withoutEdition(title: string): string {
    return title.replace(EDITION, '').trim() || title
}

//! Resolution
// A well known song matches hundreds of recordings that all score 100, because
// every compilation and live album counts as its own recording. Taking the first
// hit lands on an arbitrary repackaging with no genres attached, so rank the top
// scorers and keep the one that looks like the original studio release.
//
// Scores are only comparable within one text search. Recordings matched by ISRC
// are all exact, so their caller drops the score and the rest decides.
function rankRecordings(recordings: Recording[] | null | undefined): string[] {
    if (!Array.isArray(recordings) || recordings.length === 0) return []

    const best = Math.max(...recordings.map((entry) => entry.score || 0))
    const tied = recordings.filter((entry) => (entry.score || 0) === best)

    const scored = tied.map((entry) => {
        const groups = (entry.releases || [])
            .map((release) => release?.['release-group'])
            .filter((group): group is ReleaseGroup => !!group)
        return {
            entry,
            // An original pressing beats a bare recording with no releases at
            // all, which in turn beats one that only ever appeared on
            // compilations or live albums.
            repackaged: groups.length === 0 ? 1 : groups.every(isRepackaging) ? 2 : 0,
            video: entry.video === true ? 1 : 0,
            date: entry['first-release-date'] || '9999',
            disambiguation: entry.disambiguation ? 1 : 0
        }
    })

    scored.sort(
        (a, b) =>
            a.repackaged - b.repackaged ||
            a.video - b.video ||
            a.date.localeCompare(b.date) ||
            a.disambiguation - b.disambiguation
    )
    return scored.map(({ entry }) => asMbid(entry.id)).filter((id): id is string => id !== null)
}

// Preferred route: the ISRC from Deezer is an exact identifier, so it needs no
// fuzzy matching to find the song. A search accepts many at once, which turns a
// request per song into a request per batch.
//
// An ISRC does not identify one recording though. Labels reissue a track under
// its original ISRC, so a remaster and the pressing it was cut from share one
// code. Every id is returned, most original first: the first is the one to look
// up, and the rest are other places the same audio may have been analysed.
async function resolveIsrcs(isrcs: string[], signal?: AbortSignal): Promise<Map<string, string[]>> {
    const resolved = new Map<string, string[]>()
    const wanted = isrcs.filter((isrc) => ISRC.test(isrc))
    if (wanted.length === 0) return resolved

    const params = new URLSearchParams({
        fmt: 'json',
        limit: String(SEARCH_PAGE_SIZE),
        query: `isrc:(${wanted.join(' OR ')})`
    })
    const body = await request<{ recordings?: Recording[] }>(`${API_BASE}/recording?${params}`, signal, {
        priority: PRIORITY.resolve
    })

    const recordings = Array.isArray(body?.recordings) ? body.recordings : []
    for (const isrc of wanted) {
        const matches = recordings
            .filter((entry) => Array.isArray(entry.isrcs) && entry.isrcs.includes(isrc))
            .map((entry) => ({ ...entry, score: 0 }))
        const ids = rankRecordings(matches)
        if (ids.length > 0) resolved.set(isrc, ids)
    }
    return resolved
}

// Fallback for tracks with no ISRC, or an ISRC MusicBrainz has never seen.
async function searchRecording(
    title: string | null | undefined,
    artist: string | null | undefined,
    signal?: AbortSignal
): Promise<string | null> {
    if (!title) return null

    const parts = [`recording:"${escapeQuery(withoutEdition(title))}"`]
    if (artist) parts.push(`artist:"${escapeQuery(artist)}"`)

    const params = new URLSearchParams({ fmt: 'json', limit: '25', query: parts.join(' AND ') })
    const body = await request<{ recordings?: Recording[] }>(`${API_BASE}/recording?${params}`, signal)
    return rankRecordings(body && body.recordings)[0] ?? null
}

//! Public Lookup
// Everything about one recording, in one request.
async function lookupRecording(id: string, signal?: AbortSignal): Promise<Enrichment> {
    return extractRecording(
        await request(`${API_BASE}/recording/${id}?fmt=json&inc=${RECORDING_INC}`, signal)
    )
}

//! Export
export {
    startRun,
    resolveIsrcs,
    searchRecording,
    lookupRecording,
    UnavailableError,
    extractRecording,
    canonicalReleaseGroup,
    rankRecordings,
    asMbid,
    escapeQuery,
    withoutEdition,
    rankNamed,
    request,
    productionCredits,
    externalLinks,
    ISRC_BATCH_SIZE
}

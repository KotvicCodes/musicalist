// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { SongRow } from './types.js'
import { isSafeExternalUrl } from './url.js'

const LINK_LABELS: Record<string, string> = {
    wikidata: 'Wikidata',
    discogs: 'Discogs',
    allmusic: 'AllMusic',
    secondhandsongs: 'SecondHandSongs'
}

const MBID = /^[0-9a-f-]{36}$/i

// Where a song can be read about elsewhere. MusicBrainz links are community
// editable, so each one passes the same check here as when it is opened.
export function externalLinks(song: Partial<SongRow>): { label: string; url: string }[] {
    const candidates: [string, string | null | undefined][] = [
        ['Deezer', song.deezerUrl],
        [
            'MusicBrainz',
            song.mbRecordingId && MBID.test(song.mbRecordingId)
                ? `https://musicbrainz.org/recording/${song.mbRecordingId}`
                : null
        ],
        ...Object.entries(LINK_LABELS).map(([key, label]): [string, string | undefined] => [
            label,
            song.links?.[key]
        ])
    ]
    return candidates.flatMap(([label, url]) => (isSafeExternalUrl(url) ? [{ label, url }] : []))
}

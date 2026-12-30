// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

//! Scope
// The main process decides what is handed to the operating system. The page uses
// the same check only to avoid drawing a link that would then be refused.

//! External Links
// shell.openExternal passes the URL straight to the OS, which will launch
// whatever is registered for the scheme: a mail client, a file manager, a
// protocol handler installed by some other application. Only web addresses on the
// sites below get through.
//
// Parsing rather than pattern matching is the point. A regex anchored on
// `https?://` still lets `https:/\/` and a scheme-relative `//example.com`
// through on some parsers, and says nothing about what the rest of the string
// is; the URL parser answers the actual question, which is what scheme the
// system would end up dispatching on.
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])

// Every site the app has a reason to send somebody to. MusicBrainz links are
// community editable, so an http address alone is not proof of a good one.
const ALLOWED_HOSTS = [
    'deezer.com',
    'musicbrainz.org',
    'wikidata.org',
    'discogs.com',
    'allmusic.com',
    'secondhandsongs.com',
    'github.com'
]

function isSafeExternalUrl(value: unknown): value is string {
    if (typeof value !== 'string') return false

    let parsed
    try {
        // No base, so anything without its own scheme is rejected rather than
        // quietly resolved against the app's own file:// origin.
        parsed = new URL(value)
    } catch {
        return false
    }

    // `https://deezer.com@example.com/` reads like one site and opens another.
    if (parsed.username || parsed.password) return false

    return (
        ALLOWED_PROTOCOLS.has(parsed.protocol) &&
        ALLOWED_HOSTS.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))
    )
}

//! Export
export { isSafeExternalUrl, ALLOWED_HOSTS }

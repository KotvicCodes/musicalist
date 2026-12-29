// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

//! Why
// The page may not touch the network, and artwork is no reason to let it. It
// asks for `cover://art/<hash>/<size>` instead, and the main process turns that
// into the one address it can mean. Neither side ever handles a free-form URL,
// so a response that put something else in the artwork field reaches nothing.

export const COVER_SCHEME = 'cover'

// Thumbnails in the list and one large image in the detail panel, both at twice
// their size on screen so they stay sharp on a dense display.
export type CoverSize = 120 | 500

const SOURCE = /^https:\/\/(?:e-)?cdns?-images\.dzcdn\.net\/images\/cover\/([0-9a-f]{32})\//
const REQUEST = /^cover:\/\/art\/([0-9a-f]{32})\/(120|500)$/

// What the page puts in an <img>, or null when the row has no usable artwork.
export function coverRequest(coverArt: unknown, size: CoverSize): string | null {
    const hash = typeof coverArt === 'string' ? SOURCE.exec(coverArt)?.[1] : undefined
    return hash ? `${COVER_SCHEME}://art/${hash}/${size}` : null
}

// Where that image really is, or null for anything not produced above.
export function coverSource(requestUrl: string): string | null {
    const match = REQUEST.exec(requestUrl)
    if (!match) return null
    const [, hash, size] = match
    return `https://cdn-images.dzcdn.net/images/cover/${hash}/${size}x${size}-000000-80-0-0.jpg`
}

//! Loading
// Recent images are kept in memory so scrolling back up a list does not fetch
// them again. They are never written to disk.
const MEMORY_LIMIT = 600
const REQUEST_TIMEOUT_MS = 10000

interface Cover {
    bytes: ArrayBuffer
    type: string
}

const covers = new Map<string, Promise<Cover | null>>()

async function download(source: string): Promise<Cover | null> {
    try {
        const response = await fetch(source, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
        const type = response.headers.get('content-type') ?? ''
        if (!response.ok || !/^image\/(?:jpeg|png|webp)$/.test(type)) return null
        return { bytes: await response.arrayBuffer(), type }
    } catch {
        return null
    }
}

export async function loadCover(requestUrl: string): Promise<Response> {
    const source = coverSource(requestUrl)
    if (!source) return new Response(null, { status: 404 })

    let pending = covers.get(source)
    if (!pending) {
        pending = download(source)
        if (covers.size >= MEMORY_LIMIT) covers.delete(covers.keys().next().value!)
        covers.set(source, pending)
    }

    const cover = await pending
    if (!cover) {
        // A failure is not worth remembering: the next look may well work.
        covers.delete(source)
        return new Response(null, { status: 404 })
    }
    return new Response(cover.bytes, { headers: { 'Content-Type': cover.type } })
}

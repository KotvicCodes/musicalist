// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import { textToArray, withoutRepeats } from './text.js'

//! Why
// People already have their songs in a file: a playlist, a spreadsheet, an export
// from a streaming service. This turns any of those into one song per line, which
// goes into the text area to be checked before anything is looked up.

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024

const AUDIO_EXTENSION = /\.(?:mp3|flac|m4a|ogg|opus|wav|aac|wma|aiff?|alac)$/i

// "01 - ", "01. " and "1-01 " in front of a file name. A separator is required
// so "99 Luftballons" and "1979" keep their numbers.
const TRACK_NUMBER = /^(?:\d{1,2}-)?\d{1,3}(?:\s*[-.)_]\s+|\.\s*)/

//! File Names
// Splits on both slashes, because a playlist made on Windows can be opened
// anywhere. A web address is a stream rather than a song name.
function songFromPath(path: string): string | null {
    if (/^[a-z][a-z0-9+.-]+:\/\//i.test(path) && !/^file:/i.test(path)) return null

    let name = path.split(/[\\/]/).pop() ?? ''
    if (/^file:/i.test(path)) {
        try {
            name = decodeURIComponent(name)
        } catch {
            // Not encoded after all, so it is already the name.
        }
    }
    return name.replace(AUDIO_EXTENSION, '').replace(TRACK_NUMBER, '').replace(/_/g, ' ').trim() || null
}

//! M3U
function parseM3u(lines: string[]): (string | null)[] {
    const songs: (string | null)[] = []
    let titled = false
    for (const line of lines) {
        const info = /^#EXTINF:[^,]*,(.+)$/i.exec(line)
        if (info) {
            songs.push(info[1].trim())
            titled = true
        } else if (line && !line.startsWith('#')) {
            // The path after a title is the same song again.
            if (!titled) songs.push(songFromPath(line))
            titled = false
        }
    }
    return songs
}

//! PLS
function parsePls(lines: string[]): (string | null)[] {
    const entries = new Map<number, { title?: string; file?: string }>()
    for (const line of lines) {
        const field = /^(Title|File)(\d+)=(.+)$/i.exec(line)
        if (!field) continue
        const entry = entries.get(Number(field[2])) ?? {}
        entry[field[1].toLowerCase() as 'title' | 'file'] = field[3].trim()
        entries.set(Number(field[2]), entry)
    }
    return [...entries.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, { title, file }]) => title ?? (file ? songFromPath(file) : null))
}

//! CSV And TSV
// One pass over the characters, so a large or malformed file costs no more than
// its length.
function parseTable(text: string, delimiter: string): string[][] {
    const table: string[][] = []
    let row: string[] = []
    let cell = ''
    let quoted = false

    for (let index = 0; index < text.length; index += 1) {
        const char = text[index]
        if (quoted) {
            if (char !== '"') cell += char
            else if (text[index + 1] === '"') {
                cell += '"'
                index += 1
            } else quoted = false
        } else if (char === '"' && cell === '') quoted = true
        else if (char === delimiter) {
            row.push(cell)
            cell = ''
        } else if (char === '\n') {
            row.push(cell.replace(/\r$/, ''))
            table.push(row)
            row = []
            cell = ''
        } else cell += char
    }
    if (cell || row.length > 0) table.push([...row, cell])
    return table
}

const TITLE_HEADERS = ['title', 'track name', 'track title', 'track', 'song', 'song name', 'name']
const ARTIST_HEADERS = ['artist', 'artist name', 'artist name(s)', 'artists', 'author']

// The apostrophe the exporter puts in front of anything a spreadsheet would run
// as a formula. Only that one goes: 'Til Tuesday keeps its own.
const plainCell = (cell: string | undefined) => (cell ?? '').replace(/^'(?=[=+\-@\t\r])/, '').trim()

function parseSpreadsheet(text: string): (string | null)[] {
    // A separator inside quotes is part of a name.
    const [firstLine] = text.replace(/"[^"]*"/g, '').split('\n', 1)
    const delimiter = ['\t', ';', ','].find((candidate) => firstLine.includes(candidate)) ?? ','
    const [header = [], ...body] = parseTable(text, delimiter)

    const names = header.map((name) => name.trim().toLowerCase())
    const column = (wanted: string[]) =>
        wanted.map((name) => names.indexOf(name)).find((index) => index !== -1)
    const title = column(TITLE_HEADERS)
    const artist = column(ARTIST_HEADERS)
    const query = column(['query'])

    // No header to go by: the first column is the best guess at the song.
    if (title === undefined && query === undefined) {
        return [header, ...body].map((row) => plainCell(row[0]))
    }
    return body.map((row) => {
        const name = title === undefined ? '' : plainCell(row[title])
        if (!name) return query === undefined ? null : plainCell(row[query])
        const by = artist === undefined ? '' : plainCell(row[artist])
        return by ? `${by} - ${name}` : name
    })
}

//! Any File
// Returns null for a file that is not text at all.
export function parsePlaylist(fileName: string, contents: string): string[] | null {
    const text = contents.replace(/^\uFEFF/, '')
    if (text.includes('\0')) return null

    const extension = /\.([a-z0-9]+)$/i.exec(fileName)?.[1].toLowerCase()
    const lines = () => text.split(/\r?\n/).map((line) => line.trim())

    let songs: (string | null)[]
    if (extension === 'm3u' || extension === 'm3u8') songs = parseM3u(lines())
    else if (extension === 'pls') songs = parsePls(lines())
    else if (extension === 'csv' || extension === 'tsv') songs = parseSpreadsheet(text)
    else return textToArray(text)

    // A line break inside a quoted cell would otherwise become two songs.
    // Nothing else is tidied: these are names from a list that was already one,
    // so a title that starts with "1." really does.
    const flat = songs.map((song) => (song ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean)
    return withoutRepeats(flat)
}

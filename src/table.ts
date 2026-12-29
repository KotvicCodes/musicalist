// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { SongRow } from './types.js'
import { effectiveYear, formatDuration, moodWord } from './analysis.js'
import { camelotNumber } from './camelot.js'
import { coverRequest } from './cover.js'
import { escapeHtml } from './text.js'

//! Columns
export type ColumnId =
    'title' | 'bpm' | 'key' | 'energy' | 'dance' | 'mood' | 'year' | 'length' | 'genre'

type SortValue = string | number | null

interface Column {
    // What a sort compares. Null sorts last either way round, because a song
    // with no tempo is neither the slowest nor the fastest.
    value(row: SongRow): SortValue
    // Which way the first click sorts: the end people are looking for.
    first: 'ascending' | 'descending'
}

const COLUMNS: Record<ColumnId, Column> = {
    title: { value: (row) => row.title ?? row.query, first: 'ascending' },
    bpm: { value: (row) => row.bpm, first: 'ascending' },
    key: {
        value: (row) => {
            const number = camelotNumber(row.camelotKey)
            return number === null ? null : number * 2 + (row.camelotKey!.endsWith('B') ? 1 : 0)
        },
        first: 'ascending'
    },
    energy: { value: (row) => row.energy, first: 'descending' },
    dance: { value: (row) => row.danceability, first: 'descending' },
    mood: { value: (row) => row.valence, first: 'descending' },
    year: { value: (row) => effectiveYear(row), first: 'ascending' },
    length: { value: (row) => row.durationMs, first: 'ascending' },
    genre: { value: (row) => genreOf(row), first: 'ascending' }
}

export interface Sort {
    column: ColumnId
    direction: 'ascending' | 'descending'
}

//! Sorting
// One collator for the whole sort. Building the comparison per call is what
// makes localeCompare slow on a long list.
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

export function sortRows(rows: SongRow[], sort: Sort | null): SongRow[] {
    if (!sort) return rows
    const { value } = COLUMNS[sort.column]
    const sign = sort.direction === 'ascending' ? 1 : -1

    return rows
        .map((row) => ({ row, value: value(row) }))
        .sort((a, b) => {
            if (a.value === null || b.value === null) {
                return Number(a.value === null) - Number(b.value === null)
            }
            const order =
                typeof a.value === 'number' && typeof b.value === 'number'
                    ? a.value - b.value
                    : collator.compare(String(a.value), String(b.value))
            return order * sign
        })
        .map(({ row }) => row)
}

// Each click on a heading moves on: the useful direction, the other one, then
// back to the order of the list.
export function nextSort(current: Sort | null, column: ColumnId): Sort | null {
    const { first } = COLUMNS[column]
    if (current?.column !== column) return { column, direction: first }
    if (current.direction !== first) return null
    return { column, direction: first === 'ascending' ? 'descending' : 'ascending' }
}

//! Cells
export function genreOf(row: Partial<SongRow>): string | null {
    return row.wikiGenres?.[0] ?? row.deezerGenres?.[0] ?? null
}

export function keyChip(camelotKey: string | null | undefined): string {
    const number = camelotNumber(camelotKey)
    return number === null ? '' : `<span class="key key--${number}">${camelotKey}</span>`
}

export function meter(value: number, label: string): string {
    const percent = Math.round(value * 100)
    return `<span class="level"><meter min="0" max="100" value="${percent}" aria-label="${escapeHtml(label)}"></meter><span class="level__value">${percent}</span></span>`
}

export function coverImage(coverArt: unknown, size: 120 | 500): string {
    const source = coverRequest(coverArt, size)
    return `<span class="cover">${source ? `<img src="${source}" alt="" decoding="async" draggable="false" />` : ''}</span>`
}

// The nine cells of a row. The caller owns the <tr>, because it outlives its
// contents while a song fills in.
export function rowCells(row: SongRow, pending: boolean): string {
    // Something still on its way must not look the same as something that does
    // not exist.
    const gap = pending
        ? '<span class="gap gap--pending"></span>'
        : '<span class="gap" title="No source has this">?</span>'
    const text = (value: unknown) =>
        value === null || value === undefined || value === '' ? gap : escapeHtml(value)
    const level = (value: number | null, label: string) =>
        typeof value === 'number' ? meter(value, label) : gap

    if (!row.found) {
        // Its own cells rather than one wide one, so the columns stay the same
        // when a narrow list hides some of them.
        return `<td class="cell cell--song">
            <span class="cover"></span>
            <span class="song">
                <span class="song__title">${escapeHtml(row.query)}</span>
                <span class="song__problem">${escapeHtml(row.error ?? 'Not found')}</span>
            </span>
        </td>${'<td class="cell"></td>'.repeat(7)}<td class="cell cell--genre"></td>`
    }

    const check = row.matchConfidence === 'low' ? '<span class="song__check">Check match</span>' : ''
    return `<td class="cell cell--song">
            ${coverImage(row.coverArt, 120)}
            <span class="song">
                <span class="song__title">${text(row.title)}${check}</span>
                <span class="song__artist">${text(row.author)}</span>
            </span>
        </td>
        <td class="cell cell--number">${text(typeof row.bpm === 'number' ? Math.round(row.bpm) : null)}</td>
        <td class="cell">${keyChip(row.camelotKey) || gap}</td>
        <td class="cell">${level(row.energy, 'Energy')}</td>
        <td class="cell">${level(row.danceability, 'Danceability')}</td>
        <td class="cell">${text(moodWord(row.energy, row.valence))}</td>
        <td class="cell cell--number">${text(effectiveYear(row))}</td>
        <td class="cell cell--number">${text(row.durationMs ? formatDuration(row.durationMs) : null)}</td>
        <td class="cell cell--genre">${text(genreOf(row))}</td>`
}

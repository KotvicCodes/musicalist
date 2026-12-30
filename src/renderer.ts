// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ExportFormat, RowUpdate, SongRow } from './types.js'
import type { ColumnId, Sort } from './table.js'

//! Import
import { summarise } from './analysis.js'
import { mixesWith, relateKeys, tempoGap } from './camelot.js'
import { binValues, decadeBins, histogram, keyWheel } from './charts.js'
import { filterRows } from './filter.js'
import { keepKnown } from './merge.js'
import { MAX_IMPORT_BYTES, parsePlaylist } from './playlist.js'
import { songDetail, summaryCells } from './song-card.js'
import { nextSort, rowCells, sortRows } from './table.js'
import { textToArray } from './text.js'

//! Constants
const REPO_URL = 'https://github.com/KotvicCodes/musicalist#readme'

// Has to match --row-height in index.css. Every row is the same height, so
// which rows are on screen is arithmetic and only those exist in the page.
const ROW_HEIGHT = 48
const SPARE_ROWS = 8

// The summary covers the whole list, so it is redrawn at a steady pace during a
// run rather than on every update.
const SUMMARY_DELAY_MS = 250

const EXAMPLE = [
    'Daft Punk - One More Time',
    'Fleetwood Mac - Dreams',
    'Sabrina Carpenter - Espresso',
    'Massive Attack - Teardrop',
    'Stevie Wonder - Superstition',
    'The Weeknd - Blinding Lights',
    'Miles Davis - So What',
    'Metallica - Master of Puppets',
    'Billie Eilish - BIRDS OF A FEATHER',
    'New Order - Blue Monday',
    'Dolly Parton - Jolene',
    'Kendrick Lamar - Not Like Us'
].join('\n')

//! Helpers
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

// These elements are fixed by index.html; fail at the missing control rather
// than leaving an unchecked null in every event callback.
function element<T extends Element = HTMLElement>(id: string): T {
    const found = document.getElementById(id)
    if (!found) throw new Error('A required application control is missing.')
    return found as Element as T
}

const show = (target: Element, visible: boolean) => target.classList.toggle('hidden', !visible)

// Leaves the page alone when nothing changed, which keeps a text selection and
// spares the browser a repaint.
const written = new WeakMap<Element, string>()
function setHtml(target: Element, html: string): boolean {
    if (written.get(target) === html) return false
    written.set(target, html)
    target.innerHTML = html
    return true
}

//! Elements
const progressQ = element<HTMLProgressElement>('progressQ')
const statusQ = element('statusQ')
const stopButtonQ = element<HTMLButtonElement>('stopButtonQ')
const retryButtonQ = element<HTMLButtonElement>('retryButtonQ')
const editButtonQ = element<HTMLButtonElement>('editButtonQ')
const exportStatusQ = element('exportStatusQ')
const exportJsonQ = element<HTMLButtonElement>('exportJsonQ')
const exportCsvQ = element<HTMLButtonElement>('exportCsvQ')

const composerQ = element('composerQ')
const composerStatusQ = element('composerStatusQ')
const inputTextareaQ = element<HTMLTextAreaElement>('inputTextareaQ')
const separatorQ = element<HTMLSelectElement>('separatorQ')
const scrapeButtonQ = element<HTMLButtonElement>('scrapeButtonQ')
const importInputQ = element<HTMLInputElement>('importInputQ')

const resultsQ = element('resultsQ')
const wheelQ = element('wheelQ')
const chartsQ = element('chartsQ')
const figuresQ = element<HTMLDetailsElement>('figuresQ')
const summaryStatsQ = element('summaryStatsQ')

const filterInputQ = element<HTMLInputElement>('filterInputQ')
const minBpmQ = element<HTMLInputElement>('minBpmQ')
const maxBpmQ = element<HTMLInputElement>('maxBpmQ')
const filterStatusQ = element<HTMLSelectElement>('filterStatusQ')
const mixFilterQ = element<HTMLButtonElement>('mixFilterQ')
const filterCountQ = element('filterCountQ')
const clearFilterQ = element<HTMLButtonElement>('clearFilterQ')

const scrollerQ = element('scrollerQ')
const tableQ = element<HTMLTableElement>('tableQ')
const rowsQ = element<HTMLTableSectionElement>('rowsQ')
const emptyQ = element('emptyQ')
const detailQ = element('detailQ')
const detailBodyQ = element('detailBodyQ')

//! State
// One entry per song asked for, in list order. A song has a place on screen from
// the moment the run starts, and its row arrives and fills in afterwards.
interface Entry {
    query: string
    row: SongRow | null
    pending: boolean
    // Stands in on screen until there is a row, and never leaves this file.
    blank: SongRow
}

// Only what the list, its filters and its sorting read.
const newEntry = (query: string): Entry => ({
    query,
    row: null,
    pending: true,
    blank: {
        query,
        title: query,
        found: true,
        incomplete: true,
        bpm: null,
        energy: null,
        danceability: null,
        valence: null,
        camelotKey: null,
        durationMs: null,
        originalReleaseDate: null,
        releaseDate: [],
        matchConfidence: null
    } as unknown as SongRow
})

let entries: Entry[] = []
let busy = false

// The songs on screen after filtering and sorting, as places in `entries`.
let view: number[] = []
let sort: Sort | null = null
let selected: number | null = null
let mixTarget: number | null = null

const shownRow = ({ row, blank }: Entry) => row ?? blank

const rowsSoFar = () => entries.flatMap(({ row }) => (row ? [row] : []))

//! The List

//* Which songs, in which order
const bpmLimit = (input: HTMLInputElement) => (input.value === '' ? null : Number(input.value))

function currentFilters() {
    return {
        status: filterStatusQ.value,
        query: filterInputQ.value,
        minBpm: bpmLimit(minBpmQ),
        maxBpm: bpmLimit(maxBpmQ),
        mixWith: mixTarget === null ? null : entries[mixTarget].row
    }
}

function isFiltered(): boolean {
    const { status, query, minBpm, maxBpm, mixWith } = currentFilters()
    return status !== 'all' || !!query.trim() || minBpm !== null || maxBpm !== null || !!mixWith
}

function updateView(): void {
    renderMixFilter()
    const filtered = isFiltered()
    if (filtered || sort) {
        const filters = currentFilters()
        // A song nothing is known about yet has not been found, so it stays out
        // of that view and is part of every other one that fits it.
        const listed = filters.status === 'found' ? rowsSoFar() : entries.map(shownRow)
        const places = new Map(entries.map((entry, index) => [shownRow(entry), index]))
        view = sortRows(filterRows(listed, filters), sort).map((row) => places.get(row)!)
    } else {
        view = entries.map((_, index) => index)
    }

    show(emptyQ, view.length === 0)
    show(clearFilterQ, filtered)
    filterCountQ.textContent = filtered ? `${view.length} of ${plural(entries.length, 'song')}` : ''
    renderRows()
}

//* Only the rows on screen
// Every row keeps its element while it stays in view, so a song filling in
// repaints its own cells and nothing around it.
const rowElements = new Map<number, HTMLTableRowElement>()
const spaceAbove = document.createElement('tr')
const spaceBelow = document.createElement('tr')
for (const spacer of [spaceAbove, spaceBelow]) {
    spacer.setAttribute('aria-hidden', 'true')
    spacer.className = 'table__space'
}

const setHeight = (target: HTMLElement, rows: number) => {
    target.style.height = `${rows * ROW_HEIGHT}px`
}

function rowElement(index: number): HTMLTableRowElement {
    let row = rowElements.get(index)
    if (!row) {
        row = document.createElement('tr')
        row.className = 'table__row'
        row.id = `song-${index}`
        row.dataset.index = String(index)
        rowElements.set(index, row)
    }
    setHtml(row, rowCells(shownRow(entries[index]), entries[index].pending))
    row.setAttribute('aria-selected', String(index === selected))
    return row
}

function renderRows(): void {
    const first = Math.max(0, Math.floor(scrollerQ.scrollTop / ROW_HEIGHT) - SPARE_ROWS)
    const visible = Math.ceil(scrollerQ.clientHeight / ROW_HEIGHT) + 2 * SPARE_ROWS
    const shown = view.slice(first, first + visible)

    const wanted = shown.map((index, offset) => {
        const row = rowElement(index)
        row.setAttribute('aria-rowindex', String(first + offset + 2))
        return row
    })
    const kept = new Set(shown)
    for (const index of rowElements.keys()) {
        if (!kept.has(index)) rowElements.delete(index)
    }

    setHeight(spaceAbove, Math.min(first, view.length))
    setHeight(spaceBelow, Math.max(0, view.length - first - shown.length))

    const next = [spaceAbove, ...wanted, spaceBelow]
    const same =
        rowsQ.children.length === next.length &&
        next.every((row, position) => rowsQ.children[position] === row)
    if (!same) rowsQ.replaceChildren(...next)
    tableQ.setAttribute('aria-rowcount', String(view.length + 1))
}

//* Repainting
// Anything that changes the list asks for a repaint, and however many ask within
// one frame get one between them.
let viewFrame = 0
function scheduleView(): void {
    viewFrame ||= requestAnimationFrame(() => {
        viewFrame = 0
        updateView()
        renderDetail()
    })
}

let scrollFrame = 0
scrollerQ.addEventListener(
    'scroll',
    () => {
        scrollFrame ||= requestAnimationFrame(() => {
            scrollFrame = 0
            renderRows()
        })
    },
    { passive: true }
)
new ResizeObserver(() => renderRows()).observe(scrollerQ)

//! The Summary
const percentBins = (values: (number | null)[]) =>
    binValues(
        values,
        { from: 0, to: 1, step: 0.1 },
        (from, to) => `${Math.round(from * 100)} to ${Math.round(to * 100)}`
    )

function renderSummary(): void {
    const rows = rowsSoFar().filter((row) => row.found)
    const summary = summarise(entries.map(({ row }) => row))

    setHtml(wheelQ, keyWheel(rows))

    const chart = (title: string, value: string, picture: string, ends: [string, string]) =>
        `<figure class="graph"><figcaption>${title} <strong>${value || '&nbsp;'}</strong></figcaption>${picture}<div class="graph__ends"><span>${ends[0]}</span><span>${ends[1]}</span></div></figure>`
    const percent = (value: number | null) => (value === null ? '' : `${Math.round(value * 100)}`)

    const tempos = binValues(
        rows.map((row) => row.bpm),
        { from: 60, to: 200, step: 10 },
        (from, to) => `${from} to ${to} BPM`
    )
    const decades = decadeBins(rows)
    setHtml(
        chartsQ,
        [
            chart('Median BPM', String(summary.medianBpm ?? ''), histogram(tempos, 'Songs by tempo'), [
                '60',
                '200'
            ]),
            chart(
                'Energy',
                percent(summary.energy.mean),
                histogram(percentBins(rows.map((row) => row.energy)), 'Songs by energy'),
                ['calm', 'intense']
            ),
            chart(
                'Danceability',
                percent(summary.danceability.mean),
                histogram(percentBins(rows.map((row) => row.danceability)), 'Songs by danceability'),
                ['low', 'high']
            ),
            decades.length
                ? chart(
                      'Top decade',
                      decades.reduce((best, bin) => (bin.count > best.count ? bin : best)).label,
                      histogram(decades, 'Songs by decade'),
                      [decades[0].label, decades.length > 1 ? decades[decades.length - 1].label : '']
                  )
                : chart('Top decade', '', histogram([{ label: '', count: 0 }], 'Songs by decade'), [
                      '',
                      ''
                  ])
        ].join('')
    )
    if (figuresQ.open) setHtml(summaryStatsQ, summaryCells(summary).join(''))
}

let summaryTimer = 0
function scheduleSummary(): void {
    summaryTimer ||= window.setTimeout(() => {
        summaryTimer = 0
        renderSummary()
    }, SUMMARY_DELAY_MS)
}

figuresQ.addEventListener('toggle', renderSummary)

// A key on the wheel narrows the list to that key, and again to undo it.
wheelQ.addEventListener('click', (event) => {
    const key = (event.target as Element).closest<SVGElement>('[data-key]')?.dataset.key
    if (!key) return
    filterInputQ.value = filterInputQ.value === key ? '' : key
    updateView()
})

//! The Selected Song
function mixesFor(index: number): { index: number; row: SongRow }[] {
    const song = entries[index].row
    if (!song?.found) return []

    const closeness = { same: 0, relative: 1, adjacent: 1, clash: 2 }
    return entries
        .flatMap(({ row }, place) =>
            row && row !== song && row.found && mixesWith(song, row) ? [{ index: place, row }] : []
        )
        .map((mix) => ({
            ...mix,
            // The nearest key first, then songs at the same speed before ones at half
            // or double it, then the nearest tempo.
            distance:
                closeness[relateKeys(song.camelotKey, mix.row.camelotKey)!] * 1000 +
                (Math.abs(song.bpm! - mix.row.bpm!) > tempoGap(song.bpm!, mix.row.bpm!) ? 500 : 0) +
                tempoGap(song.bpm!, mix.row.bpm!)
        }))
        .sort((a, b) => a.distance - b.distance)
}

const retryInput = () => detailBodyQ.querySelector<HTMLInputElement>('#retryInputQ')

// Replacing a text box in the middle of a composed character loses it.
let composing = false
detailBodyQ.addEventListener('compositionstart', () => (composing = true))
detailBodyQ.addEventListener('compositionend', () => {
    composing = false
    scheduleView()
})

// The song the panel was last drawn for, to tell a refresh from a new song.
let drawn = ''

function renderDetail(): void {
    const entry = selected === null ? undefined : entries[selected]
    show(detailQ, !!entry)
    if (!entry || selected === null || composing) return

    const { row, pending, query } = entry
    const drawing = `${selected} ${query}`
    const input = drawing === drawn ? retryInput() : null
    const focused = !!input && document.activeElement === input
    const opened = !!input?.closest('details')?.open
    drawn = drawing

    const changed = setHtml(
        detailBodyQ,
        songDetail(row ?? { query, found: false }, {
            pending,
            busy,
            searched: !!row,
            mixes: mixesFor(selected)
        })
    )

    // Details keep arriving while somebody types a new search, so what they have
    // typed is carried over.
    const next = changed && input ? retryInput() : null
    if (!input || !next) return
    // A song that is no longer found has the box in the open, not inside details.
    const around = next.closest('details')
    if (opened && around) around.open = true
    next.value = input.value
    if (focused) {
        next.focus({ preventScroll: true })
        next.setSelectionRange(input.selectionStart, input.selectionEnd)
    }
}

function select(index: number | null): void {
    if (index !== selected) detailQ.scrollTop = 0
    selected = index
    if (index === null) tableQ.removeAttribute('aria-activedescendant')
    else tableQ.setAttribute('aria-activedescendant', `song-${index}`)
    renderDetail()
    renderRows()
}

function selectAndReveal(index: number): void {
    select(index)
    const place = view.indexOf(index)
    if (place === -1) return
    const top = place * ROW_HEIGHT
    const height = scrollerQ.clientHeight - tableQ.tHead!.offsetHeight
    if (top < scrollerQ.scrollTop) scrollerQ.scrollTop = top
    else if (top + ROW_HEIGHT > scrollerQ.scrollTop + height) {
        scrollerQ.scrollTop = top + ROW_HEIGHT - height
    }
}

rowsQ.addEventListener('click', (event) => {
    const row = (event.target as Element).closest<HTMLElement>('[data-index]')
    if (row) select(Number(row.dataset.index))
})

element('closeDetailQ').addEventListener('click', () => {
    select(null)
    tableQ.focus()
})

detailBodyQ.addEventListener('click', (event) => {
    const target = event.target as Element

    const link = target.closest<HTMLAnchorElement>('a[href]')
    if (link) {
        event.preventDefault()
        window.electronAPI.openExternal(link.href)
        return
    }

    const mix = target.closest<HTMLElement>('[data-select]')
    if (mix) return selectAndReveal(Number(mix.dataset.select))

    const action = target.closest<HTMLElement>('[data-action]')?.dataset.action
    if (action === 'retry') retrySelected()
    if (action === 'mixes') {
        mixTarget = selected
        updateView()
    }
})

detailBodyQ.addEventListener('keydown', (event) => {
    if ((event.target as Element).id !== 'retryInputQ' || event.isComposing) return
    if (event.key === 'Enter') retrySelected()
})

// Artwork that will not load leaves its plain square rather than a broken icon.
document.addEventListener(
    'error',
    (event) => {
        if (event.target instanceof HTMLImageElement) event.target.remove()
    },
    true
)

//! Sorting And Filtering
tableQ.tHead!.addEventListener('click', (event) => {
    const column = (event.target as Element).closest<HTMLElement>('[data-sort]')?.dataset.sort
    if (!column) return
    sort = nextSort(sort, column as ColumnId)
    for (const heading of tableQ.tHead!.querySelectorAll<HTMLElement>('[data-sort]')) {
        heading.removeAttribute('aria-sort')
        if (sort && heading.dataset.sort === sort.column) {
            heading.setAttribute('aria-sort', sort.direction)
        }
    }
    scrollerQ.scrollTop = 0
    updateView()
})

function renderMixFilter(): void {
    const song = mixTarget === null ? null : entries[mixTarget].row
    show(mixFilterQ, !!song)
    if (song) mixFilterQ.textContent = `Mixes with ${song.title}`
}

function clearFilters(): void {
    filterInputQ.value = ''
    minBpmQ.value = ''
    maxBpmQ.value = ''
    filterStatusQ.value = 'all'
    mixTarget = null
}

for (const control of [filterInputQ, minBpmQ, maxBpmQ, filterStatusQ]) {
    control.addEventListener('input', () => {
        scrollerQ.scrollTop = 0
        updateView()
    })
}
mixFilterQ.addEventListener('click', () => {
    mixTarget = null
    updateView()
})
clearFilterQ.addEventListener('click', () => {
    clearFilters()
    updateView()
})

//! Looking Songs Up
// Where each song of the current run belongs in `entries`. A whole list maps
// onto itself, and looking one song up again maps onto the row it replaces.
let targets: number[] = []

// What was known about each of those songs before the run, for the same search.
let before: (SongRow | null)[] = []

function applyRow(place: number, row: SongRow, pending: boolean): void {
    const entry = entries[targets[place]]
    if (entry) Object.assign(entry, { row: keepKnown(before[place], row, pending), pending })
}

function applyUpdates(updates: RowUpdate[]): void {
    for (const { index, row, pending } of updates) applyRow(index, row, pending)
    renderProgress()
    scheduleView()
    scheduleSummary()
}

window.electronAPI.onProgress((updates) => {
    // Anything still in the post when a run ends has already been covered by the
    // run's own answer.
    if (busy) applyUpdates(updates)
})

function renderProgress(): void {
    const total = targets.length
    const searched = targets.filter((index) => entries[index].row).length
    const complete = targets.filter((index) => entries[index].row && !entries[index].pending).length

    show(progressQ, busy)
    progressQ.max = total * 2
    progressQ.value = searched + complete
    if (!busy) return
    statusQ.textContent =
        searched < total
            ? `Finding songs, ${searched} of ${total}`
            : `Adding genres and credits, ${complete} of ${total}`
}

function setBusy(next: boolean): void {
    busy = next
    scrapeButtonQ.disabled = next
    stopButtonQ.disabled = false
    show(stopButtonQ, next)
    show(retryButtonQ, !next && incompleteEntries().length > 0)
    renderProgress()
}

const incompleteEntries = () =>
    entries.flatMap(({ row }, index) => (!row || row.incomplete || row.error ? [index] : []))

function describeOutcome(stopped: boolean): string {
    const missed = entries.filter(({ row }) => row && !row.found && !row.error).length
    const incomplete = incompleteEntries().length
    if (stopped) return `Stopped. ${plural(entries.length - incomplete, 'song')} complete.`

    const parts = [
        missed ? `${missed} not found` : '',
        incomplete ? `${incomplete} incomplete because a source did not answer` : ''
    ].filter(Boolean)
    return parts.length ? `Done, ${parts.join(', ')}.` : `Done, ${plural(entries.length, 'song')}.`
}

async function run(indexes: number[], fresh: boolean): Promise<void> {
    if (busy || indexes.length === 0) return
    targets = indexes
    before = indexes.map((index) => entries[index].row)
    for (const index of indexes) entries[index].pending = true
    setBusy(true)
    scheduleView()

    try {
        const result = await window.electronAPI.runLookup(
            indexes.map((index) => entries[index].query),
            fresh
        )
        if (result.ok) {
            result.rows.forEach((row, place) => {
                if (row) applyRow(place, row, false)
            })
        }
        setBusy(false)
        // A failure is already a finished sentence written by whichever client
        // failed. Rows that arrived before it stay on screen and exportable.
        statusQ.textContent = result.ok ? describeOutcome(result.stopped) : result.message
    } catch {
        // The handler returns its failures, so reaching here means the bridge
        // itself is broken rather than the lookup.
        setBusy(false)
        statusQ.textContent = 'Something went wrong during the lookup.'
    }

    for (const index of targets) entries[index].pending = false
    scheduleView()
    renderSummary()
}

function retrySelected(): void {
    const input = retryInput()
    const query = input?.value.trim()
    if (busy || selected === null || !query) return
    input!.blur()

    // The answer to the old search says nothing about the new one.
    if (query !== entries[selected].query) entries[selected] = newEntry(query)
    run([selected], true)
}

//* A whole new list
// Songs read from a file are already one title each, so they are used as they are
// for as long as nobody edits the text.
let imported: { text: string; songs: string[] } | null = null

function songsAsked(): string[] {
    const { value } = inputTextareaQ
    if (imported?.text === value && separatorQ.value === 'newline') return imported.songs
    return textToArray(value, separatorQ.value)
}

function startList(): void {
    const songs = songsAsked()
    if (songs.length === 0) {
        composerStatusQ.textContent = 'Enter at least one song.'
        inputTextareaQ.focus()
        return
    }
    if (busy) return

    openings += 1
    entries = songs.map(newEntry)
    rowElements.clear()
    composerStatusQ.textContent = ''
    exportStatusQ.textContent = ''
    clearFilters()
    selected = null
    showResults(true)
    scrollerQ.scrollTop = 0
    renderSummary()
    tableQ.focus()
    run(
        entries.map((_, index) => index),
        false
    )
}

function showResults(visible: boolean): void {
    show(resultsQ, visible)
    show(composerQ, !visible)
    for (const button of [exportCsvQ, exportJsonQ]) show(button, visible)
    show(editButtonQ, entries.length > 0)
    editButtonQ.textContent = visible ? 'Edit list' : 'Back to results'
    if (!visible) inputTextareaQ.focus()
}

scrapeButtonQ.addEventListener('click', startList)
editButtonQ.addEventListener('click', () => showResults(resultsQ.classList.contains('hidden')))
retryButtonQ.addEventListener('click', () => run(incompleteEntries(), true))

// The main process owns the controller, so this only has to ask. The button
// disables itself because a second press has nothing left to do.
stopButtonQ.addEventListener('click', () => {
    stopButtonQ.disabled = true
    window.electronAPI.cancelLookup()
})

//! Opening A File
// Counts up whenever the text stops belonging to the file being read, so that a
// slow file cannot overwrite a newer one or something typed in the meantime.
let openings = 0
inputTextareaQ.addEventListener('input', () => (openings += 1))

async function openFile(file: File): Promise<void> {
    openings += 1
    const opening = openings
    showResults(false)
    if (file.size > MAX_IMPORT_BYTES) {
        composerStatusQ.textContent = 'That file is over 5 MB, which is too large for a song list.'
        return
    }

    const songs = await file.text().then(
        (text) => parsePlaylist(file.name, text),
        () => null
    )
    if (opening !== openings) return
    if (!songs || songs.length === 0) {
        composerStatusQ.textContent =
            'No songs found in that file. Playlists, spreadsheets and text files work.'
        return
    }
    imported = { text: songs.join('\n'), songs }
    inputTextareaQ.value = imported.text
    separatorQ.value = 'newline'
    composerStatusQ.textContent = `${plural(songs.length, 'song')} ready to look up.`
    scrapeButtonQ.focus()
}

element('importButtonQ').addEventListener('click', () => importInputQ.click())
importInputQ.addEventListener('change', () => {
    const [file] = importInputQ.files ?? []
    if (file) openFile(file)
    // Choosing the same file twice in a row should work twice.
    importInputQ.value = ''
})

const carriesFile = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false

document.addEventListener('dragover', (event) => {
    if (!carriesFile(event)) return
    event.preventDefault()
    document.body.classList.add('dropping')
})
document.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) document.body.classList.remove('dropping')
})
document.addEventListener('drop', (event) => {
    if (!carriesFile(event)) return
    event.preventDefault()
    document.body.classList.remove('dropping')
    const [file] = event.dataTransfer!.files
    if (file) openFile(file)
})

element('exampleButtonQ').addEventListener('click', () => {
    inputTextareaQ.value = EXAMPLE
    separatorQ.value = 'newline'
    startList()
})

//! Export
async function exportAs(format: ExportFormat): Promise<void> {
    const rows = rowsSoFar()
    if (rows.length === 0) return
    exportStatusQ.textContent = 'Saving…'
    try {
        const result = await window.electronAPI.exportResults(
            rows,
            summarise(entries.map(({ row }) => row)),
            format
        )

        if (result.saved) {
            exportStatusQ.textContent = `Saved ${result.fileName}.`
        } else {
            // No reason means the user simply closed the save dialog, which
            // needs no comment.
            exportStatusQ.textContent = result.reason ? `Could not save: ${result.reason}.` : ''
        }
    } catch {
        exportStatusQ.textContent = 'Could not save the results.'
    }
}

exportJsonQ.addEventListener('click', () => exportAs('json'))
exportCsvQ.addEventListener('click', () => exportAs('csv'))

//! Links
element('helpButtonQ').addEventListener('click', () => {
    window.electronAPI.openExternal(REPO_URL)
})

//! Keyboard
inputTextareaQ.addEventListener('keydown', (event) => {
    // An Enter that confirms an IME composition belongs to the input method,
    // not to the app; acting on it would look up a half-typed title.
    if (event.isComposing) return
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !busy) {
        event.preventDefault()
        startList()
    }
})

const STEPS: Record<string, number> = {
    ArrowDown: 1,
    ArrowUp: -1,
    PageDown: 10,
    PageUp: -10,
    Home: -Infinity,
    End: Infinity
}

tableQ.addEventListener('keydown', (event) => {
    const step = STEPS[event.key]
    if (step === undefined || view.length === 0) return
    event.preventDefault()
    const place = selected === null ? -1 : view.indexOf(selected)
    const next = place === -1 && Number.isFinite(step) ? 0 : place + step
    selectAndReveal(view[Math.min(view.length - 1, Math.max(0, next))])
})

document.addEventListener('keydown', (event) => {
    if (
        event.key === 'f' &&
        (event.ctrlKey || event.metaKey) &&
        !resultsQ.classList.contains('hidden')
    ) {
        event.preventDefault()
        filterInputQ.select()
        return
    }
    if (event.key !== 'Escape' || event.isComposing) return

    // Escape undoes the nearest thing: the text being typed, then the open
    // panel, and only then the run.
    if (event.target === filterInputQ && filterInputQ.value) return
    if (selected !== null) {
        event.preventDefault()
        select(null)
        tableQ.focus()
    } else if (busy && !stopButtonQ.disabled) {
        event.preventDefault()
        stopButtonQ.click()
    }
})

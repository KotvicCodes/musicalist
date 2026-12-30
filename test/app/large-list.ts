// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import { ipcMain } from 'electron'
import assert from 'node:assert/strict'

import type { RowUpdate, SongRow } from '../../src/types.js'
import { songRow } from '../helpers.js'
import type { App } from './harness.js'
import { suite } from './suite.js'

//! A list far longer than most people have, which has to feel the same as a short
//! one. The limits are generous because test machines are slow and shared; they are
//! here to catch work that grows with the list, not to measure milliseconds.
const COUNT = 5000

const rows: SongRow[] = Array.from({ length: COUNT }, (_, index) =>
    songRow({
        query: `Song ${index}`,
        title: `Song ${index}`,
        author: `Artist ${index % 400}`,
        bpm: 60 + ((index * 37) % 140),
        camelotKey: `${(index % 12) + 1}${index % 2 ? 'A' : 'B'}`,
        energy: ((index * 13) % 100) / 100,
        danceability: ((index * 7) % 100) / 100,
        valence: ((index * 3) % 100) / 100
    })
)

function replaceLookup(): void {
    ipcMain.removeHandler('run-lookup')
    ipcMain.handle('run-lookup', async (event) => {
        for (const pending of [true, false]) {
            for (let start = 0; start < COUNT; start += 100) {
                const updates: RowUpdate[] = rows
                    .slice(start, start + 100)
                    .map((row, place) => ({ index: start + place, row, pending }))
                event.sender.send('lookup-progress', updates)
                await new Promise((resolve) => setTimeout(resolve, 10))
            }
        }
        return { ok: true, rows, stopped: false }
    })
}

// How long the page is busy with one action, painting included. The clock goes in
// as text, because the page's own policy refuses to run strings as code.
const timed = (app: App, action: string): Promise<number> =>
    app.window.webContents.executeJavaScript(
        `(async () => {
            const started = performance.now()
            ${action}
            await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)))
            return performance.now() - started
        })()`
    )

const domRows = (app: App) => app.page(() => document.querySelectorAll('.table__row').length)

suite([
    [
        `streams ${COUNT} songs without the window locking up`,
        async (app) => {
            replaceLookup()
            await app.fill('#inputTextareaQ', rows.map((row) => row.query).join('\n'))
            await app.page(() => {
                const state = window as unknown as { longest: number; last: number }
                state.longest = 0
                state.last = performance.now()
                const tick = () => {
                    const now = performance.now()
                    state.longest = Math.max(state.longest, now - state.last)
                    state.last = now
                    requestAnimationFrame(tick)
                }
                requestAnimationFrame(tick)
            })
            await app.click('#scrapeButtonQ')
            // The last frame takes in every row again with the run's own answer.
            await app.until(
                'the run',
                async () => (await app.text('#statusQ')) === `Done, ${COUNT} songs.`,
                60_000
            )
            const longest = await app.page(() => (window as unknown as { longest: number }).longest)
            console.log(`        longest frame ${Math.round(longest)} ms`)
            assert.ok(longest < 3000, `${longest}`)
        }
    ],
    ['keeps only the rows on screen in the page', async (app) => assert.ok((await domRows(app)) < 60)],
    [
        'scrolls to the end and shows the last song',
        async (app) => {
            await app.page(() => {
                const list = document.getElementById('scrollerQ')!
                list.scrollTop = list.scrollHeight
            })
            await app.until('the end', async () => (await app.titles()).includes(`Song ${COUNT - 1}`))
            assert.ok((await domRows(app)) < 60)
        }
    ],
    [
        'sorts, filters and selects promptly',
        async (app) => {
            const actions: [string, string][] = [
                ['sort', `document.querySelector('[data-sort="title"] button').click()`],
                ['sort by energy', `document.querySelector('[data-sort="energy"] button').click()`],
                [
                    'filter',
                    `const f = document.getElementById('filterInputQ'); f.value = 'artist 12'; f.dispatchEvent(new Event('input'))`
                ],
                ['select', `document.querySelector('.table__row').click()`],
                ['clear', `document.getElementById('clearFilterQ').click()`]
            ]
            for (const [name, action] of actions) {
                const took = await timed(app, action)
                console.log(`        ${name} ${Math.round(took)} ms`)
                assert.ok(took < 700, `${name} took ${took}`)
            }
        }
    ]
])

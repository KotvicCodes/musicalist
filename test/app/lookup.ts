// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import { dialog, ipcMain, shell } from 'electron'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'

import { installFakeServices } from './fake-services.js'
import { sleep, type App } from './harness.js'
import { suite } from './suite.js'

//! Looking songs up, from an empty window to an exported file.
const services = installFakeServices()
const opened: string[] = []
shell.openExternal = async (url) => void opened.push(url)

const finished = (app: App) =>
    app.until('the run to finish', async () => /^(Done|Stopped)/.test(await app.text('#statusQ')))

suite([
    [
        'asks for a song before doing anything',
        async (app) => {
            await app.click('#scrapeButtonQ')
            assert.equal(await app.text('#composerStatusQ'), 'Enter at least one song.')
            assert.equal(services.calls.length, 0)
        }
    ],
    [
        'an Enter that belongs to an input method does not start a run',
        async (app) => {
            await app.fill('#inputTextareaQ', 'Amber Static\nBorrowed Light\nNowhere To Be Found')
            await app.page(() => {
                const text = document.getElementById('inputTextareaQ')!
                for (const init of [{ isComposing: true, ctrlKey: true }, {}]) {
                    text.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ...init }))
                }
            })
            assert.equal(await app.text('#resultsQ'), '')
        }
    ],
    [
        'Ctrl+Enter starts it, and every song is on screen straight away',
        async (app) => {
            await app.page(() => document.getElementById('inputTextareaQ')!.focus())
            await app.press('Enter', ['control'])
            await app.until('the list', async () => (await app.titles()).length === 3, 1000)
            assert.deepEqual(await app.titles(), [
                'Amber Static',
                'Borrowed Light',
                'Nowhere To Be Found'
            ])
            assert.notEqual(await app.text('#stopButtonQ'), '')
        }
    ],
    [
        'fills in tempo, key, energy and genre',
        async (app) => {
            await finished(app)
            assert.equal(await app.text('#statusQ'), 'Done, 1 not found.')
            const first = await app.text('.table__row')
            for (const value of ['The Halyards', '120', '8A', '80', 'Upbeat', '1994', 'dream pop']) {
                assert.ok(first.includes(value), `${value} in ${first}`)
            }
            assert.equal(await app.text('#stopButtonQ'), '')
        }
    ],
    [
        'loads artwork through the app, never from the page',
        async (app) => {
            await app.until('artwork', () =>
                app.page(() => {
                    const image = document.querySelector<HTMLImageElement>('.table__row img')
                    return !!image?.src.startsWith('cover:') && image.naturalWidth > 0
                })
            )
            const refused = await app.page(async () => {
                const image = new Image()
                const loaded = new Promise((resolve) => {
                    image.onload = () => resolve(false)
                    image.onerror = () => resolve(true)
                })
                image.src = 'https://cdn-images.dzcdn.net/images/cover/x/120x120.jpg'
                return loaded
            })
            assert.equal(refused, true)
            // The refusal is the point of the check, so its complaint is expected.
            app.errors.length = 0
        }
    ],
    [
        'opens only links it trusts, in the browser',
        async (app) => {
            await app.click('.table__row')
            assert.ok((await app.text('#detailQ')).includes('Wikidata'))
            assert.ok(!(await app.text('#detailQ')).includes('Discogs'))
            await app.page(() =>
                [...document.querySelectorAll<HTMLElement>('.link')]
                    .find((link) => link.innerText === 'Wikidata')!
                    .click()
            )
            await sleep(50)
            assert.deepEqual(opened, ['https://www.wikidata.org/wiki/Q1'])
        }
    ],
    [
        'a missed song can be searched for again in place',
        async (app) => {
            await app.page(() => document.querySelectorAll<HTMLElement>('.table__row')[2].click())
            await app.fill('#retryInputQ', 'Cold Harbour')
            await app.click('[data-action="retry"]')
            await finished(app)
            assert.deepEqual(await app.titles(), ['Amber Static', 'Borrowed Light', 'Cold Harbour'])
            assert.equal(await app.text('.detail__title'), 'Cold Harbour')
        }
    ],
    [
        'exports what is on screen',
        async (app) => {
            const target = path.join(tmpdir(), `musicalist-test-${process.pid}.csv`)
            dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })
            await app.click('#exportCsvQ')
            await app.until('the export', async () =>
                (await app.text('#exportStatusQ')).startsWith('Saved')
            )
            const csv = await readFile(target, 'utf8')
            assert.equal(csv.trim().split('\r\n').length, 4)
            assert.ok(csv.includes('Cold Harbour'))
        }
    ],
    [
        'a file that cannot be written says why, and never where',
        async (app) => {
            dialog.showSaveDialog = async () => ({
                canceled: false,
                filePath: path.join(tmpdir(), 'no-such-folder', 'private.csv')
            })
            await app.click('#exportJsonQ')
            await app.until('the failure', async () =>
                (await app.text('#exportStatusQ')).startsWith('Could not')
            )
            assert.equal(await app.text('#exportStatusQ'), 'Could not save: ENOENT.')
        }
    ],
    [
        'running the list again asks only about what is new',
        async (app) => {
            await app.click('#editButtonQ')
            await app.fill('#inputTextareaQ', 'Amber Static\nBorrowed Light\nDust & Diesel')
            const before = services.calls.length
            await app.click('#scrapeButtonQ')
            await finished(app)
            const searches = services.calls.slice(before).filter((url) => url.includes('/search'))
            assert.equal(searches.length, 1)
            assert.equal(await app.text('#statusQ'), 'Done, 3 songs.')
        }
    ],
    [
        'Escape stops a run and keeps what it had',
        async (app) => {
            services.musicbrainzBusy = true
            await app.click('#editButtonQ')
            await app.fill('#inputTextareaQ', 'Cold Harbour live\nAmber Static live')
            await app.click('#scrapeButtonQ')
            await app.until('both songs', async () => (await app.text('#rowsQ')).includes('120'))
            const pressed = Date.now()
            await app.press('Escape')
            await finished(app)
            assert.ok(Date.now() - pressed < 1000)
            assert.equal(await app.text('#statusQ'), 'Stopped. 0 songs complete.')
            assert.equal((await app.titles()).length, 2)
        }
    ],
    [
        'songs left incomplete can be tried again together',
        async (app) => {
            services.musicbrainzBusy = false
            await app.click('#retryButtonQ')
            await finished(app)
            assert.equal(await app.text('#statusQ'), 'Done, 2 songs.')
            assert.equal(await app.text('#retryButtonQ'), '')
        }
    ],
    [
        'no connection ends the run with a sentence, not a wall of errors',
        async (app) => {
            services.offline = true
            await app.click('#editButtonQ')
            await app.fill('#inputTextareaQ', 'One\nTwo\nThree')
            await app.click('#scrapeButtonQ')
            await app.until('the message', async () =>
                (await app.text('#statusQ')).startsWith('Could not')
            )
            assert.equal(
                await app.text('#statusQ'),
                'Could not reach Deezer. Check your internet connection.'
            )
            assert.notEqual(await app.text('#retryButtonQ'), '')
        }
    ],
    [
        'a broken bridge does not put its own message on screen',
        async (app) => {
            for (const channel of ['run-lookup', 'export-results']) {
                ipcMain.removeHandler(channel)
                ipcMain.handle(channel, () => {
                    throw new Error('/private/path')
                })
            }
            await app.click('#retryButtonQ')
            await app.until('the message', async () =>
                (await app.text('#statusQ')).startsWith('Something')
            )
            assert.equal(await app.text('#statusQ'), 'Something went wrong during the lookup.')
            assert.equal(await app.text('#stopButtonQ'), '')
        }
    ]
])

// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict'

import { installFakeServices, SONGS } from './fake-services.js'
import { sleep, type App } from './harness.js'
import { suite } from './suite.js'

//! Finding your way around a list once it is there.
installFakeServices()

// Hands the page a file the way dropping one on the window does.
const drop = (app: App, name: string, contents: string) =>
    app.page(
        (fileName, text) => {
            const data = new DataTransfer()
            data.items.add(new File([text], fileName))
            document.body.dispatchEvent(
                new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true })
            )
        },
        name,
        contents
    )

const selectedTitle = (app: App) => app.text('[aria-selected="true"] .song__title')

suite([
    [
        'a file that is not text is turned away',
        async (app) => {
            await drop(app, 'song.mp3', 'ID3\0\0\0')
            await app.until('the message', async () =>
                (await app.text('#composerStatusQ')).startsWith('No songs found')
            )
        }
    ],
    [
        'a slow file does not replace a newer one, and titles stay as they are',
        async (app) => {
            await app.page(() => {
                const read = File.prototype.text
                File.prototype.text = async function () {
                    if (this.name === 'slow.txt') await new Promise((done) => setTimeout(done, 300))
                    return read.call(this)
                }
            })
            await drop(app, 'slow.txt', 'First song')
            await drop(app, 'new.m3u', '#EXTINF:1,1. Outside\n/a.mp3')
            await sleep(450)
            const text = () => app.page(() => document.querySelector('textarea')!.value)
            assert.equal(await text(), '1. Outside')
        }
    ],
    [
        'a dropped playlist fills the list',
        async (app) => {
            const playlist = SONGS.map(({ artist, title }) => `#EXTINF:1,${artist} - ${title}\n/x.mp3`)
            await drop(app, 'set.m3u', playlist.join('\n'))
            await app.until('the songs', async () =>
                (await app.text('#composerStatusQ')).startsWith('4 songs')
            )
            await app.click('#scrapeButtonQ')
            await app.until('the run', async () => (await app.text('#statusQ')).startsWith('Done'))
            assert.deepEqual(
                await app.titles(),
                SONGS.map(({ title }) => title)
            )
            await app.photograph('library')
        }
    ],
    [
        'a heading sorts both ways and then lets go',
        async (app) => {
            const energy = '[data-sort="energy"] button'
            await app.click(energy)
            assert.deepEqual((await app.titles())[0], 'Dust & Diesel')
            assert.equal(
                await app.page(() =>
                    document.querySelector('[data-sort="energy"]')!.getAttribute('aria-sort')
                ),
                'descending'
            )
            await app.click(energy)
            assert.deepEqual((await app.titles())[0], 'Cold Harbour')
            await app.click(energy)
            assert.deepEqual((await app.titles())[0], 'Amber Static')
        }
    ],
    [
        'filters by text, by tempo and by a key on the wheel',
        async (app) => {
            await app.fill('#filterInputQ', 'mira')
            assert.deepEqual(await app.titles(), ['Borrowed Light', 'Dust & Diesel'])
            assert.equal(await app.text('#filterCountQ'), '2 of 4 songs')

            await app.fill('#minBpmQ', '150')
            assert.deepEqual(await app.titles(), ['Dust & Diesel'])

            await app.fill('#filterInputQ', 'no such thing')
            assert.deepEqual(await app.titles(), [])
            assert.equal(await app.text('#emptyQ'), 'No songs match these filters.')

            await app.click('#clearFilterQ')
            assert.equal((await app.titles()).length, 4)
            assert.equal(await app.text('#filterCountQ'), '')

            await app.page(() =>
                document
                    .querySelector('[data-key="9A"] path')!
                    .dispatchEvent(new MouseEvent('click', { bubbles: true }))
            )
            assert.deepEqual(await app.titles(), ['Borrowed Light'])
            await app.click('#clearFilterQ')
        }
    ],
    [
        'suggests what mixes with the selected song',
        async (app) => {
            await app.click('.table__row')
            assert.equal(await app.text('.detail__title'), 'Amber Static')
            // two steps apart in tempo and next door on the wheel, or the same
            // pulse at half speed in the relative key
            assert.equal(
                (await app.text('.mixes')).replace(/\s+/g, ' '),
                '9A Borrowed Light 122 8B Cold Harbour 61'
            )
            await app.click('.mix')
            assert.equal(await selectedTitle(app), 'Borrowed Light')
        }
    ],
    [
        'the arrow keys move through the list',
        async (app) => {
            await app.page(() => document.getElementById('tableQ')!.focus())
            await app.press('Down')
            assert.equal(await selectedTitle(app), 'Cold Harbour')
            await app.press('End')
            assert.equal(await selectedTitle(app), 'Dust & Diesel')
            await app.press('Down')
            assert.equal(await selectedTitle(app), 'Dust & Diesel')
            await app.press('Home')
            assert.equal(await selectedTitle(app), 'Amber Static')
        }
    ],
    [
        'Escape closes the panel and gives the keyboard back',
        async (app) => {
            await app.press('Escape')
            assert.equal(await app.text('#detailQ'), '')
            assert.equal(await app.page(() => document.activeElement?.id), 'tableQ')
        }
    ],
    [
        'Ctrl+F goes to the filter',
        async (app) => {
            await app.press('F', ['control'])
            assert.equal(await app.page(() => document.activeElement?.id), 'filterInputQ')
        }
    ],
    [
        'nothing is cut off or overlapping at any size',
        async (app) => {
            // A song that was not found has cells of its own, which have to line up.
            await app.click('#editButtonQ')
            await app.fill('#inputTextareaQ', 'Amber Static\nBorrowed Light\nNowhere')
            await app.click('#scrapeButtonQ')
            await app.until('the run', async () => (await app.text('#statusQ')).startsWith('Done'))
            await app.click('.table__row')
            for (const [width, height] of [
                [720, 520],
                [900, 640],
                [1240, 820],
                [1900, 1000]
            ]) {
                await app.resize(width, height)
                await sleep(100)
                const layout = await app.page(() => {
                    const list = document.getElementById('scrollerQ')!
                    const song = document.querySelector('.table__row .song')!
                    return {
                        page: document.documentElement.scrollWidth - innerWidth,
                        list: list.scrollWidth - list.clientWidth,
                        rows: list.clientHeight,
                        gap: list.clientWidth - document.querySelector('.table__row')!.clientWidth,
                        song: song.getBoundingClientRect().width,
                        bar: document.querySelector('.bar')!.scrollWidth - innerWidth
                    }
                })
                const size = `${width}x${height} ${JSON.stringify(layout)}`
                assert.ok(
                    layout.page <= 0 && layout.list <= 0 && Math.abs(layout.gap) <= 1 && layout.bar <= 0,
                    size
                )
                assert.ok(layout.rows >= 140 && layout.song >= 90, size)
                await app.photograph(`library-${width}`)
            }
        }
    ]
])

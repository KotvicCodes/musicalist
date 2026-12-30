// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import test from 'node:test'
import assert from 'node:assert/strict'

import { createBatcher } from '../src/api/batcher.js'
import { createLimiter, sleep } from '../src/api/limiter.js'

//! Limiter
test('spaces the starts without waiting for the answers', async () => {
    const limiter = createLimiter(30, 10)
    const starts: number[] = []
    const begun = Date.now()

    await Promise.all(
        [1, 2, 3, 4].map(() =>
            limiter.run(async () => {
                starts.push(Date.now())
                await sleep(200)
            })
        )
    )

    for (let index = 1; index < starts.length; index += 1) {
        assert.ok(starts[index] - starts[index - 1] >= 28)
    }
    // one after another this would take over 800 ms
    assert.ok(Date.now() - begun < 600)
})

test('never has more open than it is allowed', async () => {
    const limiter = createLimiter(0, 2)
    let open = 0
    let most = 0

    await Promise.all(
        Array.from({ length: 8 }, () =>
            limiter.run(async () => {
                open += 1
                most = Math.max(most, open)
                await sleep(5)
                open -= 1
            })
        )
    )

    assert.equal(most, 2)
})

test('lets the more urgent request go first, and keeps the order of equals', async () => {
    const limiter = createLimiter(5, 1)
    const order: string[] = []
    const add = (name: string, priority: number) =>
        limiter.run(async () => void order.push(name), { priority })

    await Promise.all([add('first', 1), add('album', 2), add('search', 0), add('search again', 0)])

    assert.deepEqual(order, ['first', 'search', 'search again', 'album'])
})

test('drops a waiting request when its run is stopped, without holding up the next', async () => {
    const limiter = createLimiter(60, 1)
    const controller = new AbortController()
    let ran = false

    await limiter.run(async () => undefined)
    const dropped = limiter.run(async () => void (ran = true), { signal: controller.signal })
    controller.abort()

    await assert.rejects(dropped, { name: 'AbortError' })
    await limiter.run(async () => undefined)
    assert.equal(ran, false)
    await assert.rejects(limiter.run(async () => undefined, { signal: controller.signal }))
})

test('carries on after a request fails', async () => {
    const limiter = createLimiter(0, 1)

    await assert.rejects(limiter.run(() => Promise.reject(new Error('no'))))
    assert.equal(await limiter.run(async () => 'yes'), 'yes')
})

test('holds everything back while paused', async () => {
    const limiter = createLimiter(0, 5)
    const begun = Date.now()

    limiter.pause(80)
    await limiter.run(async () => undefined)
    assert.ok(Date.now() - begun >= 75)
})

//! Batcher
const upper = (sent: string[][]) => async (keys: string[]) => {
    sent.push(keys)
    return new Map(keys.filter((key) => key !== 'none').map((key) => [key, key.toUpperCase()]))
}

test('gathers keys that arrive together, and asks for each once', async () => {
    const sent: string[][] = []
    const batcher = createBatcher(upper(sent), { size: 10, delayMs: 10 })

    const values = await Promise.all(['a', 'b', 'a', 'none'].map((key) => batcher.load(key)))

    assert.deepEqual(values, ['A', 'B', 'A', undefined])
    assert.deepEqual(sent, [['a', 'b', 'none']])
})

test('sends a full batch at once, and the rest when told no more are coming', async () => {
    const sent: string[][] = []
    const batcher = createBatcher(upper(sent), { size: 2, delayMs: 60_000 })

    const loads = ['a', 'b', 'c'].map((key) => batcher.load(key))
    assert.deepEqual(sent, [['a', 'b']])
    batcher.flush()
    await Promise.all(loads)
    assert.equal(await batcher.load('d'), 'D')
    assert.deepEqual(sent, [['a', 'b'], ['c'], ['d']])
})

test('a batch that fails is an error for everybody in it', async () => {
    const batcher = createBatcher<string>(() => Promise.reject(new Error('down')), {
        size: 2,
        delayMs: 5
    })

    const results = await Promise.allSettled([batcher.load('a'), batcher.load('b')])
    assert.ok(results.every(({ status }) => status === 'rejected'))
})

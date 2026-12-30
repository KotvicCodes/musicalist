// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

//! Why
// Every service here limits how often a request may start, not how long one may
// take. Serialising calls behind each other honoured the limit and also added
// every response time on top of it. Spacing only the starts keeps the same
// request rate and lets slow answers overlap.

export interface Limiter {
    run<T>(task: () => Promise<T>, options?: { priority?: number; signal?: AbortSignal }): Promise<T>
    // Holds every start back, for a service that has said it is over its limit.
    pause(ms: number): void
}

interface Job {
    priority: number
    start(): void
}

// `minGapMs` separates the starts, `maxInFlight` stops a service that has gone
// quiet from collecting an unbounded pile of open sockets. A lower priority
// number goes first, and equal priorities keep the order they were asked in.
export function createLimiter(minGapMs: number, maxInFlight: number): Limiter {
    const jobs: Job[] = []
    let inFlight = 0
    let nextStartAt = 0
    let timer: ReturnType<typeof setTimeout> | null = null

    function pump(): void {
        if (timer || jobs.length === 0 || inFlight >= maxInFlight) return

        const wait = nextStartAt - Date.now()
        if (wait > 0) {
            timer = setTimeout(() => {
                timer = null
                pump()
            }, wait)
            return
        }

        nextStartAt = Date.now() + minGapMs
        jobs.shift()!.start()
        pump()
    }

    function enqueue(job: Job): void {
        const at = jobs.findIndex((queued) => queued.priority > job.priority)
        if (at === -1) jobs.push(job)
        else jobs.splice(at, 0, job)
    }

    return {
        run<T>(
            task: () => Promise<T>,
            { priority = 0, signal }: { priority?: number; signal?: AbortSignal } = {}
        ): Promise<T> {
            if (signal?.aborted) return Promise.reject(signal.reason)

            return new Promise<T>((resolve, reject) => {
                const job: Job = {
                    priority,
                    start() {
                        signal?.removeEventListener('abort', onAbort)
                        inFlight += 1
                        task()
                            .then(resolve, reject)
                            .finally(() => {
                                inFlight -= 1
                                pump()
                            })
                    }
                }
                // A stopped run takes its waiting requests out of the queue, so
                // the next run does not wait behind them.
                const onAbort = () => {
                    const at = jobs.indexOf(job)
                    if (at !== -1) jobs.splice(at, 1)
                    reject(signal!.reason)
                }

                signal?.addEventListener('abort', onAbort, { once: true })
                enqueue(job)
                pump()
            })
        },
        pause(ms: number): void {
            nextStartAt = Math.max(nextStartAt, Date.now() + ms)
        }
    }
}

//! Sleep
// Resolves early when the signal fires, so nobody waits out a back off for a run
// that has already been stopped.
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve()

    return new Promise<void>((resolve) => {
        const finish = () => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', finish)
            resolve()
        }
        const timer = setTimeout(finish, ms)
        signal?.addEventListener('abort', finish, { once: true })
    })
}

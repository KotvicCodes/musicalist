// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

//! Why
// Songs arrive one at a time, but three of the services answer many ids in one
// request. This collects the ids that turn up close together and hands them over
// as one batch, so each caller can still ask for a single song.

export interface Batcher<V> {
    load(key: string): Promise<V | undefined>
    // Sends whatever is waiting now. Called once no more keys are coming, so a
    // short list never sits out the delay.
    flush(): void
}

export function createBatcher<V>(
    loadMany: (keys: string[]) => Promise<Map<string, V>>,
    { size, delayMs }: { size: number; delayMs: number }
): Batcher<V> {
    const known = new Map<string, Promise<V | undefined>>()
    let waiting: { key: string; resolve(value: V | undefined): void; reject(reason: unknown): void }[] =
        []
    let timer: ReturnType<typeof setTimeout> | null = null
    // Set once no more keys are expected in bulk, after which waiting for
    // company would only add delay.
    let eager = false

    function send(): void {
        if (timer) clearTimeout(timer)
        timer = null
        const batch = waiting
        waiting = []
        if (batch.length === 0) return

        loadMany(batch.map((entry) => entry.key)).then(
            (values) => batch.forEach((entry) => entry.resolve(values.get(entry.key))),
            (reason) => batch.forEach((entry) => entry.reject(reason))
        )
    }

    return {
        load(key) {
            const existing = known.get(key)
            if (existing) return existing

            const promise = new Promise<V | undefined>((resolve, reject) => {
                waiting.push({ key, resolve, reject })
            })
            known.set(key, promise)

            if (waiting.length >= size) send()
            else if (!timer) timer = setTimeout(send, eager ? 0 : delayMs)
            return promise
        },
        flush() {
            eager = true
            send()
        }
    }
}

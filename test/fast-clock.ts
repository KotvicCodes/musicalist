// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

//! Why
// The clients wait out real rate limits, which would leave most of a test run
// asleep. Importing this file makes the clock and the timers of that test file run
// ten times as fast, together, so every gap keeps its proper length on the clock
// the code reads. limiter.test.ts stays on real time and covers the gaps themselves.
const SPEED = 10

const realNow = Date.now
const realSetTimeout = globalThis.setTimeout
const begun = realNow()

Date.now = () => begun + (realNow() - begun) * SPEED
globalThis.setTimeout = ((task: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) =>
    realSetTimeout(task, ms / SPEED, ...args)) as typeof setTimeout

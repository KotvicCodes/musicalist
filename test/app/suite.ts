// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import { app as electronApp } from 'electron'
import { startApp, type App } from './harness.js'

type Step = [name: string, check: (app: App) => Promise<void>]

// Steps run in order in one window, the way a person would go through them. The
// first failure ends the file, because what follows starts from its result.
export async function suite(steps: Step[]): Promise<void> {
    let code = 0
    try {
        const app = await startApp()
        for (const [name, check] of steps) {
            const started = Date.now()
            try {
                await check(app)
                console.log(`  ok    ${name} (${Date.now() - started} ms)`)
            } catch (error) {
                await app.photograph('failure').catch(() => undefined)
                console.log(`  FAIL  ${name}\n${error instanceof Error ? error.stack : error}`)
                throw error
            }
        }
        if (app.errors.length > 0) {
            console.log(`  FAIL  the page logged errors\n${app.errors.join('\n')}`)
            code = 1
        }
    } catch {
        code = 1
    }
    electronApp.exit(code)
}

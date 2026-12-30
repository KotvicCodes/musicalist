// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import * as electron from 'electron'
import type { BrowserWindow } from 'electron'
import Module from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'

//! Why
// Runs the built app itself, main process, preload and page together, in the
// Electron version it ships with. Nothing is stubbed except the network and the
// dialogs that would wait for a person.

export const root = process.env.MUSICALIST_ROOT!
const pictures = path.join(root, 'out', 'test-app', 'screenshots')

// A machine without a display has no window to photograph, so the page draws off
// screen instead. Behaviour is the same either way.
class OffscreenWindow extends electron.BrowserWindow {
    constructor(options: Electron.BrowserWindowConstructorOptions) {
        super({ ...options, webPreferences: { ...options.webPreferences, offscreen: true } })
    }
}

type Loader = { _load(request: string, ...rest: unknown[]): unknown }
const loader = Module as unknown as Loader
const load = loader._load
const patched = new Proxy(electron, {
    get: (target, name) =>
        name === 'BrowserWindow' ? OffscreenWindow : Reflect.get(target, name as keyof typeof electron)
})
loader._load = function (request, ...rest) {
    return request === 'electron' ? patched : load.call(this, request, ...rest)
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export class App {
    readonly errors: string[] = []

    constructor(readonly window: BrowserWindow) {
        window.webContents.on('console-message', ({ level, message }) => {
            if (level === 'error' || level === 'warning') this.errors.push(message)
        })
    }

    // Runs in the page. Only the function's own text gets there, so everything
    // it needs has to be passed in.
    page<Result, Args extends unknown[]>(
        task: (...args: Args) => Result,
        ...args: Args
    ): Promise<Awaited<Result>> {
        return this.window.webContents.executeJavaScript(`(${task})(...${JSON.stringify(args)})`, true)
    }

    text(selector: string): Promise<string> {
        return this.page((wanted) => {
            const found = document.querySelector<HTMLElement>(wanted)
            return found && found.offsetParent !== null ? found.innerText.trim() : ''
        }, selector)
    }

    click(selector: string): Promise<void> {
        return this.page((wanted) => document.querySelector<HTMLElement>(wanted)!.click(), selector)
    }

    fill(selector: string, value: string): Promise<void> {
        return this.page(
            (wanted, next) => {
                const input = document.querySelector<HTMLInputElement>(wanted)!
                input.value = next
                input.dispatchEvent(new Event('input', { bubbles: true }))
            },
            selector,
            value
        )
    }

    // Through the real input path, so focus and default actions behave.
    async press(keyCode: string, modifiers: Electron.InputEvent['modifiers'] = []): Promise<void> {
        for (const type of ['keyDown', 'keyUp'] as const) {
            this.window.webContents.sendInputEvent({ type, keyCode, modifiers })
        }
        await sleep(80)
    }

    async until(what: string, check: () => Promise<boolean>, timeoutMs = 15000): Promise<void> {
        const deadline = Date.now() + timeoutMs
        while (!(await check())) {
            if (Date.now() > deadline) throw new Error(`Waited too long for ${what}`)
            await sleep(40)
        }
    }

    // Titles from top to bottom, as somebody reading the list would see them.
    titles(): Promise<string[]> {
        return this.page(() =>
            [...document.querySelectorAll<HTMLElement>('.table__row .song__title')].map(
                (title) => title.firstChild?.textContent ?? ''
            )
        )
    }

    async resize(width: number, height: number): Promise<void> {
        this.window.setContentSize(width, height)
        await sleep(250)
    }

    async photograph(name: string, scheme: 'light' | 'dark' = 'light'): Promise<void> {
        const { debugger: devtools } = this.window.webContents
        if (!devtools.isAttached()) devtools.attach('1.3')
        await devtools.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-color-scheme', value: scheme }]
        })
        await sleep(150)
        const { data } = await devtools.sendCommand('Page.captureScreenshot', { format: 'png' })
        await mkdir(pictures, { recursive: true })
        await writeFile(path.join(pictures, `${name}.png`), Buffer.from(data, 'base64'))
    }
}

export async function startApp(): Promise<App> {
    const created = new Promise<BrowserWindow>((resolve) =>
        electron.app.once('browser-window-created', (_event, window) => resolve(window))
    )
    require(path.join(root, 'dist', 'index.js'))

    const app = new App(await created)
    if (app.window.webContents.isLoading()) {
        await new Promise<void>((resolve) =>
            app.window.webContents.once('did-finish-load', () => resolve())
        )
    }
    await app.resize(1240, 820)
    app.window.webContents.focus()
    return app
}

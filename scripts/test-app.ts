// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import { build as bundle } from 'esbuild'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import * as path from 'node:path'

//! Why
// Runs each file in test/app in an Electron of its own, side by side. They share
// nothing: every one gets a throwaway profile, so no run can see another's state
// or the real app's. Expects an up to date dist, which `npm run build` makes.

const root = path.resolve(__dirname, '..')
const output = path.join(root, 'out', 'test-app')
const TIMEOUT_MS = 120_000

async function run(name: string): Promise<boolean> {
    const profile = await mkdtemp(path.join(output, 'profile-'))
    const flags = [`--user-data-dir=${profile}`]
    if (process.platform === 'linux') {
        // The sandbox helper needs root to install, which a test machine may not
        // have. Without a display, Chromium draws to memory instead.
        flags.push('--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader')
        flags.push('--enable-unsafe-swiftshader', '--ozone-platform=headless')
    }

    const child = spawn(
        require('electron') as unknown as string,
        [...flags, path.join(output, `${name}.js`)],
        { env: { ...process.env, MUSICALIST_ROOT: root }, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    const lines: string[] = []
    let noise = ''
    child.stdout.on('data', (chunk) => lines.push(String(chunk)))
    child.stderr.on('data', (chunk) => (noise += String(chunk)))

    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS)
    const code = await new Promise((resolve) => child.once('exit', resolve))
    clearTimeout(timer)
    await rm(profile, { recursive: true, force: true })

    process.stdout.write(`${name}\n${lines.join('')}`)
    // Chromium complains about the missing desktop on every start, so its output
    // is only worth reading when something went wrong.
    if (code !== 0) process.stderr.write(`${name} exited with ${code}\n${noise.slice(-3000)}\n`)
    return code === 0
}

async function main(): Promise<void> {
    const wanted = process.argv.slice(2)
    const names = wanted.length > 0 ? wanted : ['lookup', 'library', 'large-list']
    await mkdir(output, { recursive: true })
    await bundle({
        absWorkingDir: root,
        entryPoints: names.map((name) => `test/app/${name}.ts`),
        outdir: output,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'es2022',
        packages: 'external'
    })
    const passed = await Promise.all(names.map(run))
    if (passed.includes(false)) process.exitCode = 1
}

main().catch(() => {
    process.stderr.write('The app tests could not be started.\n')
    process.exitCode = 1
})

// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { SongRow } from './types.js'
import { effectiveYear } from './analysis.js'
import { camelotNumber } from './camelot.js'

// Drawn as SVG with every measurement in an attribute, because the page's
// security policy refuses inline styles.

//! Key Wheel
// The Camelot wheel with each key shaded by how many songs are in it. Songs in
// touching slices mix cleanly, so a list that sits in one part of the wheel is
// one that can be played straight through.
const SIZE = 140
const CENTRE = SIZE / 2
const RINGS = { B: { inner: 47, outer: 68 }, A: { inner: 25, outer: 46 } }

function point(radius: number, turns: number): string {
    const angle = turns * 2 * Math.PI
    const x = CENTRE + radius * Math.sin(angle)
    const y = CENTRE - radius * Math.cos(angle)
    return `${x.toFixed(1)} ${y.toFixed(1)}`
}

export function keyWheel(rows: SongRow[]): string {
    const counts = new Map<string, number>()
    for (const { camelotKey } of rows) {
        if (camelotNumber(camelotKey) !== null) {
            counts.set(camelotKey!, (counts.get(camelotKey!) ?? 0) + 1)
        }
    }
    const most = Math.max(1, ...counts.values())

    const slices = []
    for (const [letter, { inner, outer }] of Object.entries(RINGS)) {
        for (let number = 1; number <= 12; number += 1) {
            const code = `${number}${letter}`
            const count = counts.get(code) ?? 0
            // Twelve sits at the top, like a clock.
            const from = (number - 0.47) / 12
            const to = (number + 0.47) / 12
            const shape = `M${point(inner, from)}L${point(outer, from)}A${outer} ${outer} 0 0 1 ${point(outer, to)}L${point(inner, to)}A${inner} ${inner} 0 0 0 ${point(inner, from)}Z`
            const [x, y] = point((inner + outer) / 2, number / 12).split(' ')
            slices.push(
                count === 0
                    ? `<path class="wheel__empty" d="${shape}"/>`
                    : `<g class="wheel__key" data-key="${code}"><title>${code}: ${count} ${count === 1 ? 'song' : 'songs'}</title><path class="wheel__slice key--${number}" fill-opacity="${(0.35 + (0.65 * count) / most).toFixed(2)}" d="${shape}"/><text x="${x}" y="${y}" dy="0.35em">${code}</text></g>`
            )
        }
    }

    const label = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([code, count]) => `${code} ${count}`)
        .join(', ')
    return `<svg class="wheel" viewBox="0 0 ${SIZE} ${SIZE}" role="img" aria-label="Keys in this list. Most common: ${label || 'none yet'}">${slices.join('')}</svg>`
}

//! Histogram
export interface Bin {
    label: string
    count: number
}

const BAR = 10
const HEIGHT = 44

export function histogram(bins: Bin[], label: string): string {
    const most = Math.max(1, ...bins.map((bin) => bin.count))
    const bars = bins.map(({ label: name, count }, index) => {
        const height = count === 0 ? 1 : Math.max(3, (count / most) * HEIGHT)
        return `<rect class="${count === 0 ? 'chart__empty' : 'chart__bar'}" x="${index * BAR + 1}" y="${(HEIGHT - height).toFixed(1)}" width="${BAR - 2}" height="${height.toFixed(1)}"><title>${name}: ${count}</title></rect>`
    })
    return `<svg class="chart" viewBox="0 0 ${bins.length * BAR} ${HEIGHT}" preserveAspectRatio="none" role="img" aria-label="${label}">${bars.join('')}</svg>`
}

// Equal steps from `from` to `to`, with anything past either end counted in the
// step nearest to it.
export function binValues(
    values: (number | null)[],
    { from, to, step }: { from: number; to: number; step: number },
    name: (start: number, end: number) => string
): Bin[] {
    const count = Math.round((to - from) / step)
    const bins = Array.from({ length: count }, (_, index) => ({
        label: name(from + index * step, from + (index + 1) * step),
        count: 0
    }))
    for (const value of values) {
        if (typeof value !== 'number' || !Number.isFinite(value)) continue
        // 0.3 / 0.1 is a hair under 3, which would put 30 with the twenties.
        const index = Math.floor((value - from) / step + 1e-9)
        bins[Math.min(count - 1, Math.max(0, index))].count += 1
    }
    return bins
}

export function decadeBins(rows: SongRow[]): Bin[] {
    const decades = rows
        .map((row) => effectiveYear(row))
        .filter((year) => year !== null)
        .map((year) => Math.floor(year / 10) * 10)
    if (decades.length === 0) return []

    // Every decade in between gets a bar, so a gap in the list looks like one. A
    // list from a single decade still gets a few empty ones for scale.
    const last = decades.reduce((a, b) => Math.max(a, b))
    const earliest = decades.reduce((a, b) => Math.min(a, b))
    const first = Math.min(last - 50, Math.max(earliest, last - 110))
    return binValues(decades, { from: first, to: last + 10, step: 10 }, (start) => `${start}s`)
}

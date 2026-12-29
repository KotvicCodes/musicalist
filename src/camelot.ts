// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

//! Why
// The Camelot wheel renames the 24 keys so that harmonic compatibility becomes
// arithmetic: two songs mix cleanly when their numbers match or sit next to each
// other. It is how anyone building a set reads a key.

//! Key Names
const PITCHES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']

const PITCH_CLASS: Record<string, number> = {
    c: 0,
    'b#': 0,
    'c#': 1,
    db: 1,
    d: 2,
    'd#': 3,
    eb: 3,
    e: 4,
    fb: 4,
    f: 5,
    'e#': 5,
    'f#': 6,
    gb: 6,
    g: 7,
    'g#': 8,
    ab: 8,
    a: 9,
    'a#': 10,
    bb: 10,
    b: 11,
    cb: 11
}

export function keyName(pitchClass: unknown, mode: unknown): string | null {
    const pitch = typeof pitchClass === 'number' ? PITCHES[pitchClass] : undefined
    if (!pitch || (mode !== 0 && mode !== 1)) return null
    return `${pitch} ${mode === 1 ? 'major' : 'minor'}`
}

//! Camelot Codes
// A fifth up is one step round the wheel, and a fifth is seven semitones. C major
// sits at 8B and its relative minor, A minor, at 8A.
export function toCamelotKey(musicalKey: unknown): string | null {
    if (typeof musicalKey !== 'string') return null
    const [pitch, scale, ...rest] = musicalKey.trim().toLowerCase().split(/\s+/)
    const pitchClass = PITCH_CLASS[pitch]
    if (pitchClass === undefined || rest.length > 0) return null

    if (scale === 'major') return `${((pitchClass * 7 + 7) % 12) + 1}B`
    if (scale === 'minor') return `${(((pitchClass + 3) * 7 + 7) % 12) + 1}A`
    return null
}

export function camelotNumber(code: string | null | undefined): number | null {
    const match = /^(1[0-2]|[1-9])[AB]$/.exec(code ?? '')
    return match ? Number(match[1]) : null
}

//! Compatibility
export type KeyRelation = 'same' | 'relative' | 'adjacent' | 'clash'

export function relateKeys(
    first: string | null | undefined,
    second: string | null | undefined
): KeyRelation | null {
    const a = camelotNumber(first)
    const b = camelotNumber(second)
    if (a === null || b === null) return null

    const sameMode = first!.slice(-1) === second!.slice(-1)
    const steps = Math.min(Math.abs(a - b), 12 - Math.abs(a - b))
    if (steps === 0) return sameMode ? 'same' : 'relative'
    return steps === 1 && sameMode ? 'adjacent' : 'clash'
}

// How far apart two tempos are in the slower song's beats, treating half and
// double time as the same pulse, because that is how they are mixed.
export function tempoGap(first: number, second: number): number {
    const slow = Math.min(first, second)
    const fast = Math.max(first, second)
    return Math.min(fast - slow, Math.abs(fast / 2 - slow))
}

// A pitch fader covers about six percent before a change of speed is obvious.
const TEMPO_TOLERANCE = 0.06

export interface Mixable {
    bpm: number | null
    camelotKey: string | null
}

export function mixesWith(a: Mixable, b: Mixable): boolean {
    const relation = relateKeys(a.camelotKey, b.camelotKey)
    if (!a.bpm || !b.bpm || relation === null || relation === 'clash') return false
    return tempoGap(a.bpm, b.bpm) <= Math.min(a.bpm, b.bpm) * TEMPO_TOLERANCE
}

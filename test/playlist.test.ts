// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import test from 'node:test'
import assert from 'node:assert/strict'

import { toCsv } from '../src/export.js'
import { parsePlaylist } from '../src/playlist.js'
import { songRow } from './helpers.js'

//! Playlists
test('reads the titles of an extended playlist, once each', () => {
    const text = [
        '\uFEFF#EXTM3U',
        '#EXTINF:354 tvg-id="x",Queen - Bohemian Rhapsody',
        'C:\\Music\\Queen\\01 - Bohemian Rhapsody.mp3',
        '#EXTINF:-1,1979',
        '/music/1979.flac'
    ].join('\r\n')

    assert.deepEqual(parsePlaylist('mix.m3u8', text), ['Queen - Bohemian Rhapsody', '1979'])
})

test('falls back to file names, from either kind of path', () => {
    const text = [
        'C:\\Music\\01 - Nirvana - Come As You Are.mp3',
        '/home/me/02. Heroes.flac',
        'file:///music/Hey%2C%20Soul%20Sister.m4a',
        '99 Luftballons.ogg',
        '1-07 Strobe.wav',
        'https://radio.example.net/live.mp3'
    ].join('\n')

    assert.deepEqual(parsePlaylist('old.m3u', text), [
        'Nirvana - Come As You Are',
        'Heroes',
        'Hey, Soul Sister',
        '99 Luftballons',
        '1-07 Strobe'
    ])
})

test('reads a PLS file in entry order', () => {
    const text = '[playlist]\nFile2=/m/Two.mp3\nTitle1=Artist - One\nFile1=/m/x.mp3\nNumberOfEntries=2'

    assert.deepEqual(parsePlaylist('a.pls', text), ['Artist - One', 'Two'])
})

//! Spreadsheets
test('reads an export from a streaming service', () => {
    const text = [
        'Track URI,Track Name,Artist Name(s),Album Name',
        'spotify:track:1,"Hey, Soul Sister",Train,Save Me',
        'spotify:track:2,"Say ""Hi""\nto Me",\'Til Tuesday,X'
    ].join('\r\n')

    assert.deepEqual(parsePlaylist('liked.csv', text), [
        'Train - Hey, Soul Sister',
        '\'Til Tuesday - Say "Hi" to Me'
    ])
})

test('reads tabs, semicolons and a file with no heading', () => {
    assert.deepEqual(parsePlaylist('a.tsv', 'Artist\tTitle\nQueen\tOne'), ['Queen - One'])
    assert.deepEqual(parsePlaylist('a.csv', 'Title;Artist\nOne;Queen'), ['Queen - One'])
    assert.deepEqual(parsePlaylist('a.csv', 'Heroes\nJolene\n'), ['Heroes', 'Jolene'])
})

test('reads back what the app itself exported', () => {
    const csv = toCsv([
        songRow({ title: '=Equals', author: 'Queen' }),
        songRow({ query: 'Lost song', found: false, title: null, author: null })
    ])

    assert.deepEqual(parsePlaylist('musicalist.csv', csv), ['Queen - =Equals', 'Lost song'])
})

test('survives a file that ends in the middle of a quoted cell', () => {
    assert.deepEqual(parsePlaylist('a.csv', 'title\n"Unfinished'), ['Unfinished'])
    assert.deepEqual(parsePlaylist('a.csv', ''), [])
})

//! Everything Else
test('reads a text file the way the text area would', () => {
    assert.deepEqual(parsePlaylist('songs.txt', '1. One\n2. Two\n'), ['One', 'Two'])
    assert.deepEqual(parsePlaylist('songs', 'One, Two'), ['One', 'Two'])
})

test('refuses a file that is not text', () => {
    assert.equal(parsePlaylist('song.m3u', 'ID3\0\0'), null)
})

test('a separator inside a quoted heading does not decide the format', () => {
    const csv = 'Title,Artist,"Album;Name"\nHeroes,Bowie,X\n'

    assert.deepEqual(parsePlaylist('songs.csv', csv), ['Bowie - Heroes'])
})

test('keeps titles that look like list numbering', () => {
    const m3u = '#EXTM3U\n#EXTINF:1,1. Outside\na.mp3\n#EXTINF:1,Outside\nb.mp3\n'

    assert.deepEqual(parsePlaylist('set.m3u', m3u), ['1. Outside', 'Outside'])
})

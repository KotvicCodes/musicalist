// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import test from 'node:test'
import assert from 'node:assert/strict'

import { pickBestHit, scoreHit, confidenceOf, normalise, MATCH_FLOOR } from '../src/match.js'

//! Helpers
const hit = (title: string, artist: string, id = 1) => ({ id, title, artist: { name: artist } })

//! Normalisation
test('folds case, diacritics and punctuation', () => {
    assert.equal(normalise('Antonín Dvořák'), 'antonin dvorak')
    assert.equal(normalise('Hey, Soul Sister!'), 'hey soul sister')
    assert.equal(normalise("Don't Stop Me Now"), 'don t stop me now')
})

test('drops the bracketed edition markers', () => {
    // which pressing this is, not which song; MusicBrainz settles that question
    assert.equal(normalise('Bohemian Rhapsody (Remastered 2011)'), 'bohemian rhapsody')
    assert.equal(normalise('Creep [Live]'), 'creep')
    assert.equal(normalise('Levels (Original Mix)'), 'levels')
    assert.equal(normalise('Levels (Extended Mix)'), 'levels')
    assert.equal(normalise('Levels (Club Mix)'), 'levels')
    assert.equal(normalise('Levels (Dub Mix)'), 'levels')
    assert.equal(normalise('Levels (VIP Mix)'), 'levels')
    assert.equal(normalise('Levels (Radio Mix)'), 'levels')
    assert.equal(normalise('Levels (Instrumental Mix)'), 'levels')
    assert.equal(normalise('Levels (Original Mix [Remastered])'), 'levels')
    assert.equal(normalise('Let It Go (From "Frozen")'), 'let it go')
})

test('drops any trailing bracket, not only ones naming a known edition word', () => {
    // a keyword list can never be complete; position is what marks a suffix
    assert.equal(normalise('Take On Me (MTV Unplugged)'), 'take on me')
    assert.equal(normalise('Levels (Extended)'), 'levels')
    assert.equal(normalise('Levels (Sped Up)'), 'levels')
    assert.equal(normalise('Levels [Nightcore] (Sped Up)'), 'levels')
})

test('keeps parenthetical words that belong to the title itself', () => {
    assert.equal(normalise("(Don't Fear) The Reaper"), 'don t fear the reaper')
    assert.equal(normalise("(Sittin' On) The Dock of the Bay"), 'sittin on the dock of the bay')
    assert.equal(normalise("(I Can't Get No) Satisfaction"), 'i can t get no satisfaction')
    assert.equal(normalise("(Don't Fear) The Reaper (Remastered 2001)"), 'don t fear the reaper')
    assert.equal(normalise('(Title (Remastered 2011))'), 'title')
    assert.equal(normalise('(Original Sin)'), 'original sin')
    assert.equal(normalise('(Club) Tropicana'), 'club tropicana')
})

test('never strips a title down to nothing when the whole name is in brackets', () => {
    assert.equal(normalise('(Intro)'), 'intro')
    assert.equal(normalise('[Untitled]'), 'untitled')
    assert.equal(normalise('(Live)'), 'live')
    assert.equal(normalise('[Instrumental]'), 'instrumental')
    assert.equal(normalise('(Intro) (Remastered 2011)'), 'intro')
    assert.equal(normalise('(Live) (Remastered 2011)'), 'live')
    assert.equal(normalise('(Live [Remastered 2011])'), 'live')
    assert.equal(normalise('([Intro])'), 'intro')
    assert.equal(normalise('()'), '')
})

test('treats a bracket that never closes as ordinary text', () => {
    assert.equal(normalise('Song (Live'), 'song live')
    assert.equal(normalise('(Live [Remastered]'), 'live')
    assert.equal(normalise('Song (Part 1]'), 'song part 1')
    assert.equal(normalise('Song (Live ] Version)'), 'song')
})

//! Scoring
test('scores an exact title and artist at the top', () => {
    assert.equal(scoreHit('Bohemian Rhapsody Queen', hit('Bohemian Rhapsody', 'Queen')), 1)
})

test('scores a parenthetical title at the top even when the query omits the brackets', () => {
    assert.equal(
        scoreHit("Don't Fear The Reaper", hit("(Don't Fear) The Reaper", 'Blue Öyster Cult')),
        1
    )
})

test('scores a title-only query at the top too', () => {
    // asking for a song without naming the artist is the ordinary case, not a
    // weak match
    assert.equal(scoreHit('Bohemian Rhapsody', hit('Bohemian Rhapsody', 'Queen')), 1)
})

test('is unmoved by an edition marker', () => {
    assert.equal(scoreHit('Bohemian Rhapsody', hit('Bohemian Rhapsody (Remastered 2011)', 'Queen')), 1)
    assert.equal(scoreHit('Levels', hit('Levels (Original Mix)', 'Avicii')), 1)
    assert.equal(scoreHit('Levels', hit('Levels (Extended Mix)', 'Avicii')), 1)
    assert.equal(scoreHit('Levels', hit('Levels (Club Mix)', 'Avicii')), 1)
    assert.equal(scoreHit('Levels', hit('Levels (Original Mix [Remastered])', 'Avicii')), 1)
    assert.equal(scoreHit('Let It Go', hit('Let It Go (From "Frozen")', 'Idina Menzel')), 1)
})

test('does not let a bare karaoke hit beat a track carrying an Original Mix suffix', () => {
    const best = pickBestHit('Levels', [
        hit('Levels (Original Mix)', 'Avicii', 1),
        hit('Levels', 'Karaoke Band', 2)
    ])

    assert.ok(best)
    assert.equal(best.hit.id, 1)
    assert.equal(best.confidence, 'high')
})

test('marks down a hit padded with words nobody asked about', () => {
    const cover = scoreHit('Creep', hit('Creep Acoustic Guitar Tribute Version', 'Studio Band'))
    const real = scoreHit('Creep', hit('Creep', 'Radiohead'))

    assert.ok(cover < real)
})

test('marks down a query the hit does not account for', () => {
    assert.ok(scoreHit('Bohemian Rhapsody', hit('Radio Ga Ga', 'Queen')) < 0.5)
})

//! Picking
test('takes the best hit rather than the first', () => {
    const best = pickBestHit('Billie Jean Michael Jackson', [
        hit('Billie Jean Karaoke Tribute', 'Party Hits', 1),
        hit('Billie Jean', 'Michael Jackson', 2)
    ])

    assert.ok(best)
    assert.equal(best.hit.id, 2)
    assert.equal(best.confidence, 'high')
})

test('keeps Deezer ordering when two hits score the same', () => {
    const best = pickBestHit('Creep', [hit('Creep', 'Radiohead', 1), hit('Creep', 'TLC', 2)])
    assert.ok(best)
    assert.equal(best.hit.id, 1)
})

test('does not let a bare karaoke hit beat an unplugged original', () => {
    const best = pickBestHit('Take On Me', [
        hit('Take On Me (MTV Unplugged)', 'a-ha', 1),
        hit('Take On Me', 'Karaoke Band', 2)
    ])

    assert.ok(best)
    assert.equal(best.hit.id, 1)
    assert.equal(best.confidence, 'high')
})

test('reads a bracket-only title by its outer bracket, not its innermost tag', () => {
    const track = hit('(Live [Remastered 2011])', 'Someone')

    assert.equal(scoreHit('Live', track), 1)
    assert.ok(scoreHit('Remastered 2011', track) < MATCH_FLOOR)
})

test('matches a song whose entire title sits inside brackets', () => {
    const intro = pickBestHit('(Intro)', [hit('(Intro)', 'The xx', 1)])
    const untitled = pickBestHit('[Untitled]', [hit('[Untitled]', 'Sigur Rós', 2)])

    assert.ok(intro)
    assert.equal(intro.hit.id, 1)
    assert.equal(intro.confidence, 'high')
    assert.ok(untitled)
    assert.equal(untitled.hit.id, 2)
    assert.equal(untitled.confidence, 'high')
})

test('refuses everything on offer when nothing answers the query', () => {
    // Deezer always returns its closest guess, so a nonsense query still gets a
    // confident wrong song unless something says no.
    assert.equal(pickBestHit('asdkjhaskdjh', [hit('Bohemian Rhapsody', 'Queen')]), null)
})

test('flags a near miss rather than refusing it', () => {
    const best = pickBestHit('Bohemain Rhapsody', [hit('Bohemian Rhapsody', 'Queen')])
    assert.ok(best)

    assert.equal(best.confidence, 'low')
})

test('handles an empty or malformed candidate list', () => {
    assert.equal(pickBestHit('Anything', []), null)
    assert.equal(pickBestHit('Anything', null), null)
    assert.equal(pickBestHit('Anything', [null, undefined]), null)
})

test('survives a hit with no title or artist', () => {
    assert.equal(pickBestHit('Anything', [{ id: 1 }]), null)
})

//! Confidence
test('names the three bands', () => {
    assert.equal(confidenceOf(1), 'high')
    assert.equal(confidenceOf(0.85), 'high')
    assert.equal(confidenceOf(0.7), 'medium')
    assert.equal(confidenceOf(0.5), 'low')
})

//! Stand-ins
test('prefers the song to a ringtone that quotes the whole search', () => {
    const picked = pickBestHit('APT. ROSE Bruno Mars', [
        { title: 'APT.', artist: { name: 'Rose' } },
        {
            title: 'APT. - Rosé & Bruno Mars (Marimba Ringtone) (Ringtone)',
            artist: { name: 'Anime Ringtones' }
        }
    ])

    assert.equal(picked?.hit.artist?.name, 'Rose')
})

test('still finds a karaoke version for somebody who asked for one', () => {
    const picked = pickBestHit('Halo karaoke', [
        { title: 'Halo', artist: { name: 'Beyoncé' } },
        { title: 'Halo (Karaoke Version)', artist: { name: 'Sing King Karaoke' } }
    ])

    assert.equal(picked?.hit.artist?.name, 'Sing King Karaoke')
    assert.equal(picked?.confidence, 'high')
})

test('an album called Tribute does not count against the artist asked for', () => {
    const picked = pickBestHit('Crazy Train Ozzy Osbourne', [
        { id: 1, title: 'Crazy Train', artist: { name: 'Another Band' } },
        {
            id: 2,
            title: 'Crazy Train',
            artist: { name: 'Ozzy Osbourne' },
            album: { title: 'Tribute' }
        }
    ])

    assert.equal(picked?.hit.id, 2)
    assert.equal(picked?.confidence, 'high')
})

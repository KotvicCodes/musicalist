// SPDX-FileCopyrightText: 2025-2026 Kotvič
// SPDX-License-Identifier: GPL-3.0-or-later

import type { FeatureField, MoodField, SongRow, Summary } from './types.js'

//! Scope
// The pure half of the renderer: given a row or a summary, hand back HTML. It
// lives apart from the renderer because that reaches for the document and the
// preload bridge the moment it loads. The functions here and in table.ts hold
// the escaping guarantees the whole output rests on, so they are the part most
// worth covering.
//! Constants
// The classifiers worth naming on screen, in the order they read best. A
// trait is listed only once it wins its own two-class model, so 0.5 is the
// threshold rather than an arbitrary cut.
const MOOD_LABELS: Partial<Record<MoodField, string>> = {
    moodAggressive: 'aggressive',
    moodParty: 'party',
    moodHappy: 'happy',
    moodSad: 'sad',
    moodRelaxed: 'relaxed',
    moodAcoustic: 'acoustic',
    moodElectronic: 'electronic',
    instrumental: 'instrumental'
}

const MOOD_THRESHOLD = 0.5

//! Dependencies
import { escapeHtml } from './text.js'
import { formatDuration, moodWord } from './analysis.js'
import { toCamelotKey } from './camelot.js'
import { externalLinks } from './links.js'
import { coverImage, keyChip, meter } from './table.js'

//! Helpers
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

//! Summary Cells
// Returns the cells as HTML. The caller owns the container and decides when
// to show it.
function summaryCells(summary: Summary): string[] {
    const cells: string[] = []

    const cell = (label: string, value: string, detail?: string) =>
        cells.push(`<div class="stat">
               <span class="stat__label">${escapeHtml(label)}</span>
               <span class="stat__value">${escapeHtml(value)}</span>
               ${detail ? `<span class="stat__detail">${escapeHtml(detail)}</span>` : ''}
          </div>`)

    cell('Songs', String(summary.found), summary.missed ? `${summary.missed} not found` : 'all found')

    if (summary.decades.length) {
        const busiest = summary.decades.reduce((a, b) => (b.count > a.count ? b : a))
        const span = `${summary.decades[0].decade}s to ${summary.decades[summary.decades.length - 1].decade}s`
        cell('Peak decade', `${busiest.decade}s`, `${plural(busiest.count, 'song')}, ${span}`)
    }

    if (summary.meanDurationMs) {
        cell(
            'Average length',
            formatDuration(summary.meanDurationMs),
            `median ${formatDuration(summary.medianDurationMs)}`
        )
    }

    if (summary.meanBpm) {
        cell(
            'Average BPM',
            String(summary.meanBpm),
            summary.bpmMissing
                ? `median ${summary.medianBpm}, ${summary.bpmMissing} unknown`
                : `median ${summary.medianBpm}`
        )
    }

    if (summary.topGenres.length) {
        const top = summary.topGenres[0]
        const runnersUp = summary.topGenres
            .slice(1, 4)
            .map((genre) => genre.name)
            .join(', ')
        cell('Top genre', top.name, runnersUp ? `then ${runnersUp}` : plural(top.count, 'song'))
    }

    if (summary.releaseTypes.length) {
        const mix = summary.releaseTypes.map((type) => `${type.name} ${type.count}`).join(', ')
        cell('Release types', summary.releaseTypes[0].name, mix)
    }

    // Guarded like every other cell: a list where nothing was found has no
    // artists to count, and "Artists 0" is noise rather than a finding.
    if (summary.artists.distinct) {
        cell(
            'Artists',
            String(summary.artists.distinct),
            summary.artists.top.length ? `most: ${summary.artists.top[0].name}` : ''
        )
    }

    if (summary.energy.mean !== null) {
        cell(
            'Average energy',
            `${Math.round(summary.energy.mean * 100)}%`,
            `${summary.energy.measured} known`
        )
    }

    if (summary.danceability.mean !== null) {
        cell(
            'Average danceability',
            `${Math.round(summary.danceability.mean * 100)}%`,
            `${summary.danceability.measured} known`
        )
    }

    if (summary.keys.top.length) {
        const top = summary.keys.top[0]
        const camelot = toCamelotKey(top.name)
        cell(
            'Common key',
            camelot ? `${top.name} (${camelot})` : top.name,
            `${plural(top.count, 'song')} of ${summary.keys.analysed} with a key`
        )
    }

    if (summary.harmonicFlow.pairsAnalysed) {
        const { compatible, pairsAnalysed } = summary.harmonicFlow
        cell(
            'Keys that flow',
            `${compatible} of ${pairsAnalysed}`,
            'neighbouring songs in compatible keys'
        )
    }

    if (summary.tempoFlow.medianDeltaBpm !== null) {
        cell(
            'Tempo steps',
            `${summary.tempoFlow.medianDeltaBpm} BPM`,
            `typical change between songs, largest ${summary.tempoFlow.maxDeltaBpm}`
        )
    }

    if (summary.loudness.measured) {
        // Larger negatives mean a louder master, so this reads as how hard the
        // list was mastered rather than as an abstract number.
        cell(
            'Master loudness',
            `${summary.loudness.meanGainDb} dB`,
            `${summary.loudness.measured} measured`
        )
    }

    if (summary.popularity.measured) {
        cell(
            'Median listens',
            summary.popularity.medianListens!.toLocaleString(),
            `on ListenBrainz, ${summary.popularity.measured} known`
        )
    }

    if (summary.labels.top.length) {
        cell(
            'Top label',
            summary.labels.top[0].name,
            `${plural(summary.labels.distinct, 'label')} across the list`
        )
    }

    if (summary.versions.count) {
        cell(
            'Not the original',
            plural(summary.versions.count, 'song'),
            summary.versions.top.map((version) => version.name).join(', ')
        )
    }

    if (summary.artists.featured) {
        cell('Collaborations', plural(summary.artists.featured, 'song'), 'with a featured artist')
    }

    if (summary.mismatched) {
        cell(
            'Worth checking',
            plural(summary.mismatched, 'song'),
            'Deezer and MusicBrainz disagree on the length'
        )
    }

    if (summary.explicit.count) {
        cell(
            'Explicit',
            `${Math.round(summary.explicit.ratio * 100)}%`,
            plural(summary.explicit.count, 'song')
        )
    }

    if (summary.reissueDrift.count) {
        cell(
            'Reissue drift',
            plural(summary.reissueDrift.count, 'song'),
            `Deezer dates them ${summary.reissueDrift.averageYears} years late on average`
        )
    }

    // The archive covers well under half a typical list, and an average over a
    // third of it should say so.
    const strongest = (Object.keys(MOOD_LABELS) as MoodField[])
        .filter((field) => summary.moods[field] !== null)
        .sort((a, b) => summary.moods[b]! - summary.moods[a]!)[0]

    if (strongest && summary.moods[strongest]! >= MOOD_THRESHOLD) {
        cell(
            'Mood',
            MOOD_LABELS[strongest]!,
            `${Math.round(summary.moods[strongest]! * 100)}% average, ${summary.audioAnalysed} analysed`
        )
    }
    return cells
}

//! A Single Song
const FEATURE_LABELS: [FeatureField, string][] = [
    ['energy', 'Energy'],
    ['danceability', 'Danceability'],
    ['valence', 'Positivity'],
    ['acousticness', 'Acoustic'],
    ['instrumentalness', 'Instrumental'],
    ['liveness', 'Live feel'],
    ['speechiness', 'Spoken word']
]

const SOURCE_NAMES = {
    deezer: 'Deezer',
    reccobeats: 'ReccoBeats',
    acousticbrainz: 'AcousticBrainz'
}

export interface DetailContext {
    pending?: boolean
    // False for a song the run never got to, which is not the same as missing.
    searched?: boolean
    // Other songs in the list this one mixes with, best placed first.
    mixes?: { index: number; row: SongRow }[]
    // A new search cannot start while another one is running.
    busy?: boolean
}

const MAX_MIXES = 6

function searchAgain(song: Partial<SongRow>, busy: boolean): string {
    return `<div class="retry">
        <label class="retry__label" for="retryInputQ">Search for</label>
        <input id="retryInputQ" class="input" type="text" value="${escapeHtml(song.query ?? '')}" spellcheck="false" />
        <button class="button" data-action="retry"${busy ? ' disabled' : ''}>Look up again</button>
    </div>`
}

function songDetail(
    song: Pick<SongRow, 'query' | 'found'> & Partial<SongRow>,
    { pending = false, searched = true, mixes = [], busy = false }: DetailContext = {}
): string {
    if (!searched) {
        return `<h2 class="detail__title">${escapeHtml(song.query)}</h2>
            <p class="detail__pending">${pending ? 'Searching.' : 'The run ended before it got to this song.'}</p>
            ${pending ? '' : searchAgain(song, busy)}`
    }
    if (!song.found) {
        return `<h2 class="detail__title">${escapeHtml(song.query)}</h2>
            <p class="detail__note">${
                song.error
                    ? `The search failed: ${escapeHtml(song.error)}`
                    : 'Not found on Deezer. Check the spelling, or add the artist name.'
            }</p>
            ${searchAgain(song, busy)}`
    }

    //* What needs a second look
    const notes = []
    if (song.matchConfidence === 'low') {
        notes.push(`This is a loose match for “${escapeHtml(song.query)}”.`)
    }
    if (song.durationDisagrees) {
        notes.push(
            `MusicBrainz has this recording at ${formatDuration(song.mbDurationMs)}, so this may be a different version.`
        )
    }
    if (song.error && !pending) {
        notes.push(`Looking it up again failed: ${escapeHtml(song.error)}`)
    } else if (song.incomplete && !pending) {
        notes.push(
            'A source did not answer, so some details are missing. Look it up again to fill them in.'
        )
    }

    //* The four figures people came for
    const fact = (label: string, value: string, detail = '') =>
        `<div class="fact"><dt>${label}</dt><dd>${value}${detail ? `<span class="fact__detail">${escapeHtml(detail)}</span>` : ''}</dd></div>`

    const facts = []
    if (typeof song.bpm === 'number') facts.push(fact('BPM', String(Math.round(song.bpm))))
    if (song.musicalKey) {
        facts.push(
            fact(
                'Key',
                keyChip(song.camelotKey ?? toCamelotKey(song.musicalKey)) || escapeHtml(song.musicalKey),
                song.camelotKey ? song.musicalKey : ''
            )
        )
    }
    const word = moodWord(song.energy, song.valence)
    if (word) facts.push(fact('Mood', word))
    if (song.durationMs) facts.push(fact('Length', formatDuration(song.durationMs)))

    const levels = FEATURE_LABELS.filter(([field]) => typeof song[field] === 'number').map(
        ([field, label]) => `<dt>${label}</dt><dd>${meter(song[field]!, label)}</dd>`
    )

    //* Everything else
    // Every trait that won its own model, strongest first.
    const traits = (Object.entries(MOOD_LABELS) as [MoodField, string][])
        .filter(([field]) => typeof song[field] === 'number' && song[field] >= MOOD_THRESHOLD)
        .sort(([a], [b]) => song[b]! - song[a]!)
        .map(([, label]) => label)

    // Deezer's date is the release it happens to serve, so show the original
    // alongside it whenever MusicBrainz disagrees.
    const deezerDate = (song.releaseDate || [])[0]
    const released =
        song.originalReleaseDate && deezerDate && song.originalReleaseDate !== deezerDate
            ? `${song.originalReleaseDate} (this release: ${deezerDate})`
            : deezerDate || song.originalReleaseDate

    const loudness = [
        typeof song.loudnessDb === 'number' ? `${song.loudnessDb} dB` : null,
        typeof song.gainDb === 'number' ? `ReplayGain ${song.gainDb} dB` : null
    ].filter(Boolean)

    // How widely known it is, from two sources that do not measure the same
    // thing, so neither is presented as the popularity.
    const reach = [
        typeof song.listenCount === 'number'
            ? `${song.listenCount.toLocaleString()} listens on ListenBrainz`
            : null,
        typeof song.popularity === 'number' ? `Deezer rank ${song.popularity.toLocaleString()}` : null
    ].filter(Boolean)

    const sources = [
        song.bpmSource ? `BPM from ${SOURCE_NAMES[song.bpmSource]}` : null,
        song.keySource ? `key from ${SOURCE_NAMES[song.keySource]}` : null,
        song.danceabilitySource ? `danceability from ${SOURCE_NAMES[song.danceabilitySource]}` : null
    ].filter(Boolean)

    const position =
        song.trackNumber && song.albumTotalTracks
            ? `track ${song.trackNumber} of ${song.albumTotalTracks}`
            : null
    const type = [song.releaseType || song.albumType, ...(song.releaseSecondaryTypes || [])].filter(
        Boolean
    )

    const rows: [string, string | null | undefined][] = [
        ['Album', [song.album, position].filter(Boolean).join(', ')],
        ['Type', type.join(', ')],
        ['Released', released],
        ['Label', song.label],
        ['Version', song.disambiguation],
        ['Genres', (song.wikiGenres?.length ? song.wikiGenres : (song.deezerGenres ?? [])).join(', ')],
        ['Tags', (song.tags ?? []).filter((tag) => !song.wikiGenres?.includes(tag)).join(', ')],
        ['Sounds', traits.join(', ')],
        ['Loudness', loudness.join(', ')],
        ['Lyrics', song.explicit ? 'explicit' : null],
        ['Reach', reach.join(', ')],
        ['Credits', (song.credits ?? []).map((credit) => `${credit.name} (${credit.role})`).join(', ')],
        ['ISRC', song.isrc],
        ['Sources', sources.join(', ')]
    ]

    const links = externalLinks(song).map(
        ({ label, url }) => `<a class="link" href="${escapeHtml(url)}">${escapeHtml(label)}</a>`
    )

    const mixList = mixes.slice(0, MAX_MIXES).map(
        ({ index, row }) => `<li><button class="mix" data-select="${index}">
                ${keyChip(row.camelotKey)}
                <span class="mix__title">${escapeHtml(row.title)}</span>
                <span class="mix__bpm">${Math.round(row.bpm!)}</span>
            </button></li>`
    )

    return `${coverImage(song.coverArt, 500)}
        <h2 class="detail__title">${escapeHtml(song.title ?? song.query)}</h2>
        <p class="detail__artist">${escapeHtml(song.author ?? 'Unknown artist')}</p>
        ${notes.map((note) => `<p class="detail__note">${note}</p>`).join('')}
        ${facts.length ? `<dl class="facts">${facts.join('')}</dl>` : ''}
        ${levels.length ? `<dl class="levels">${levels.join('')}</dl>` : ''}
        ${
            mixList.length
                ? `<h3 class="detail__heading">Mixes well with</h3><ul class="mixes">${mixList.join('')}</ul>
                   ${mixes.length > MAX_MIXES ? `<button class="button button--small" data-action="mixes">Show all ${mixes.length}</button>` : ''}`
                : ''
        }
        <dl class="about">${rows
            .filter(([, value]) => value)
            .map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`)
            .join('')}</dl>
        ${pending ? '<p class="detail__pending">Still collecting genres and credits.</p>' : ''}
        ${links.length ? `<p class="links">${links.join('')}</p>` : ''}
        <details class="wrong"${song.matchConfidence === 'low' || song.incomplete ? ' open' : ''}>
            <summary>Not the right song?</summary>
            ${searchAgain(song, busy)}
        </details>`
}

export { songDetail, summaryCells, MOOD_LABELS, MOOD_THRESHOLD }

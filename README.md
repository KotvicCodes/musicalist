# Musicalist

Musicalist takes a list of songs and tells you what is in it: BPM, key, energy, danceability, mood, artwork, genre, release date and more for every song, and the shape of the whole list at a glance. Paste titles or drop in a playlist, and sort, filter and export what comes back.

![Musicalist showing a list of songs with artwork, BPM, key, energy and danceability, next to the details of one song](docs/screenshot.png)

There is nothing to sign up for and nothing to configure. Data comes from five public services:

- [Deezer](https://developers.deezer.com/api) identifies each song and supplies the catalogue facts and artwork.
- [ReccoBeats](https://reccobeats.com) supplies energy, danceability, positivity, key and tempo.
- [MusicBrainz](https://musicbrainz.org) supplies genres, the original release date and the production credits.
- [ListenBrainz](https://listenbrainz.org) adds how much each song has been listened to.
- [AcousticBrainz](https://acousticbrainz.org) adds mood and a second opinion on key, where its archive reaches.

Your list goes to those services as searches and recording codes, and nowhere else. Musicalist has no server, no telemetry and no accounts, and it writes to disk only when you export.

The app is built with [Electron](https://www.electronjs.org).

This project follows [Semantic Versioning](https://semver.org). See the [latest release](https://github.com/KotvicCodes/musicalist/releases/latest) for the current version.

## Install

Grab the build for your system from the [releases page](https://github.com/KotvicCodes/musicalist/releases/latest).

| System                   | Download                        | What to do                                                 |
| ------------------------ | ------------------------------- | ---------------------------------------------------------- |
| macOS 13+, Apple Silicon | `musicalist-darwin-arm64-*.zip` | Unzip and move Musicalist to Applications                  |
| Windows                  | `*Setup.exe`                    | Run the installer, or take the zip if you want it portable |
| Linux                    | `*.deb` or `*.rpm`              | Install with your package manager, or take the zip         |

Musicalist 1.2.5 requires macOS 13 (Ventura) or later, including when built from source, because it uses Electron 45. For macOS 12 (Monterey), [v1.2.3](https://github.com/KotvicCodes/musicalist/releases/tag/v1.2.3) is the last published release using Electron 43. That older runtime does not receive current Electron security updates; upgrade macOS to use the current builds.

Intel Macs are not built. On an Intel Mac, or any other system without a package above, build it yourself with the steps under [Development](#development).

The `.nupkg` and `RELEASES` files on the release are used by the Windows installer's own updater. You do not need to download them.

### The first launch will warn you

The builds are not code signed, because signing needs paid Apple and Windows certificates. The apps are fine, but your system has no way to confirm that, so it will object the first time:

- **macOS** refuses to open Musicalist and offers to move it to the Bin. Open **System Settings**, go to **Privacy & Security**, scroll to the bottom, and click **Open Anyway** next to the message about Musicalist. You only need to do this once. Right clicking and choosing Open no longer works on macOS 15 and later; Apple removed that shortcut.

    If the button is not there, clear the download flag from Terminal instead and then open the app normally:

    ```
    xattr -dr com.apple.quarantine /Applications/musicalist.app
    ```

- **Windows** shows a SmartScreen prompt. Choose More info, then Run anyway.

That is the only hurdle. There is no setup step after it: every service Musicalist uses is open, so there are no accounts to create, no keys to paste, and no keychain prompt.

## Using it

Write or paste your songs, one per line, and click **Look up songs** or press Ctrl+Enter (Cmd+Enter on a Mac). Adding the artist makes the match more reliable.

**Open file**, or dropping a file on the window, reads the songs out of a playlist (`.m3u`, `.m3u8`, `.pls`), a spreadsheet export (`.csv`, `.tsv`) or a plain text file. The file is read on your machine and only the song names are used.

**Split on** decides how the text is broken up. **Auto** uses line breaks whenever the text has any and falls back to commas for a single line, which is right almost always. Pick **Comma**, **New line** or **Semicolon** yourself when it is not: a comma-separated list that wraps across several lines needs **Comma**, and a list of titles that themselves contain commas, like _Hey, Soul Sister_, needs **New line**.

Every song is on screen from the start and fills in as the answers arrive. Tempo, key, energy and danceability come first, within seconds. Genres and credits follow at the pace MusicBrainz allows. **Stop** ends a run early and keeps everything collected so far. If a service did not answer, **Try again** asks only about the songs that are missing something.

### The list

- Click a heading to sort by it, click again to reverse, and once more to return to your own order.
- Filter by title, artist, genre or key, by a BPM range, or down to the songs that need a second look.
- Click a song for everything known about it, or move through the list with the arrow keys. Escape closes the panel.
- A song that was not found, or was matched wrongly, can be searched for again from its panel without touching the rest.

### Mixing

Keys are shown as [Camelot codes](https://en.wikipedia.org/wiki/Harmonic_mixing) and coloured by their place on the wheel, so songs that go together look alike. The wheel at the top shows which keys the list uses. Click one to see only its songs.

A song's panel lists what it **mixes well with**: songs in the same, relative or neighbouring key whose tempo is within 6%, counting half and double time.

### Summary

The charts above the list show how tempo, energy, danceability and release decade are spread. **All figures** opens the rest: average and median length, top genres, release types, artists, labels, listens, how smoothly your order flows from one song to the next, and how many songs are worth checking by hand.

Reissue drift is worth explaining. Deezer serves whichever release of a song it happens to carry, which for older music is often a remaster. A 1991 track can report a 2011 release date. MusicBrainz knows the original date, so Musicalist shows both and tells you how far off Deezer is across the list.

### Export

**Export JSON** writes every field of every song plus the summary, in one self-contained file. **Export CSV** writes one row per song with lists flattened into single cells, ready for a spreadsheet. The CSV carries a UTF-8 byte order mark so Excel reads accented names correctly.

## What you get per song

| Field                                                                          | Source                                 |
| ------------------------------------------------------------------------------ | -------------------------------------- |
| Title, artists and their roles, album, album type, total tracks                | Deezer                                 |
| Release date                                                                   | Deezer                                 |
| Duration, explicit flag and rating, track and disc number                      | Deezer                                 |
| Artwork                                                                        | Deezer                                 |
| BPM                                                                            | Deezer, ReccoBeats or AcousticBrainz   |
| Musical key and Camelot code                                                   | ReccoBeats or AcousticBrainz           |
| Energy                                                                         | ReccoBeats                             |
| Danceability                                                                   | ReccoBeats or AcousticBrainz           |
| Positivity, acoustic, instrumental, live feel, spoken word                     | ReccoBeats                             |
| Loudness                                                                       | ReccoBeats, and ReplayGain from Deezer |
| Record label, barcode                                                          | Deezer                                 |
| Popularity rank, preview URL                                                   | Deezer                                 |
| ISRC, Deezer URL                                                               | Deezer                                 |
| Album genres                                                                   | Deezer                                 |
| Genres, with community vote weights                                            | MusicBrainz                            |
| Tags                                                                           | MusicBrainz                            |
| Original release date                                                          | MusicBrainz                            |
| Release type and secondary types (Live, Compilation, Soundtrack, Remix)        | MusicBrainz                            |
| Version note (live, remix, radio edit)                                         | MusicBrainz                            |
| Production credits (producer, engineer, players)                               | MusicBrainz                            |
| Canonical recording length, every known ISRC                                   | MusicBrainz                            |
| Wikidata, Discogs, AllMusic and Cover Art Archive links                        | MusicBrainz                            |
| Recording ID                                                                   | MusicBrainz                            |
| Key strength, average loudness, dynamic complexity, beat count                 | AcousticBrainz                         |
| Mood classifiers: happy, sad, aggressive, relaxed, party, acoustic, electronic | AcousticBrainz                         |
| Timbre (bright or dark), tonality, MIREX mood cluster, instrumental            | AcousticBrainz                         |
| Listen count and listener count                                                | ListenBrainz                           |
| Match confidence against your query                                            | Musicalist                             |

Where a field has more than one possible source, the first one listed that has a value wins, and the export records which it was.

## Limitations

**Audio features are estimates.** Energy, danceability and the rest are a model's opinion of a recording, shown from 0 to 100. They are good for comparing and sorting songs and are not a measurement. Tempo can come out at half or double the speed you would tap, which is why the mixing suggestions count both.

**Where the audio features come from.** ReccoBeats is free and needs no key. Its terms say that data looked up by recording code originates from Spotify, and that whoever uses it is responsible for respecting the terms of third parties. Check them before you publish or build on the exported figures.

**No source has everything.** A field nobody has a value for is shown as a question mark and exported blank, never as a zero, and averages say how many songs they cover.

**The mood classifiers stop at 2022.** The mood word in the list comes from energy and positivity and covers nearly every song. The separate classifiers in the export come from AcousticBrainz, which stopped accepting submissions in 2022, so newer songs almost never have them. The archive is also often slow or unreachable. Musicalist stops asking it for the rest of a run when it does not answer.

Musicalist deliberately ignores the archive's genre and gender classifiers, which are unreliable enough to file "Smells Like Teen Spirit" as trance; genres come from MusicBrainz instead. Its ballroom rhythm classifier is ignored for the same reason. It was trained on ballroom dance styles alone and has no way to answer "none of these", so it files ordinary rock songs as a Quickstep or a Viennese Waltz.

**Deezer genres are coarse.** They are attached to the album rather than the track, and tend toward broad buckets like Rock or Pop. That is why MusicBrainz carries the genre load here; the Deezer genres are shown as a bonus.

**Genres and credits take longer than the rest.** MusicBrainz allows one request per second, so Musicalist spaces its calls deliberately. The recording codes are resolved 25 at a time and each song then needs one lookup, which makes about two minutes for a hundred songs. When MusicBrainz is overloaded it turns most requests away, from everybody, and it takes longer still. Nothing else waits for it: in testing, tempo, key, energy and danceability for a list of 98 songs were all on screen in about eleven seconds. Songs already looked up are remembered until you close the app.

**Matching is best-effort.** Songs are matched to MusicBrainz by ISRC where Deezer provides one, which is exact. Where it does not, Musicalist falls back to a text search and picks the most original-looking recording, which is usually right but not guaranteed.

Deezer's own search is scored rather than taken on trust: Musicalist asks for several candidates, ranks them against your query, and refuses the lot when nothing is a credible answer, because a confident wrong song is worse than a row saying nothing was found. A match that scrapes through is marked in the list and carries a confidence in the export. Two further signals point at the same problem from other directions: MusicBrainz's version note says outright when a recording is a live take or a remix, and a wide gap between Deezer's duration and MusicBrainz's usually means the two are not describing the same recording at all. Adding the artist name to your query still makes everything more reliable.

## Development

Run it from source:

```bash
npm install
npm start
```

The application, Forge configuration, build tooling and tests are written in TypeScript.
`npm start`, `npm run package` and `npm run make` type-check and compile automatically.
The main process and sandboxed preload compile to CommonJS, while the renderer and
its local helpers bundle into a browser script. Generated files live in `dist/` and
are excluded from Git.

Check types, formatting and the standalone build:

```bash
npm run typecheck
npm run lint
npm run build
```

Run the tests:

```bash
npm test
```

Tests run on Node's built-in test runner through `tsx`. `npm test` first type-checks
and builds the application so the renderer and preload tests can exercise the
generated scripts. Network calls are stubbed, so the suite needs no connection.

Run the app itself through its paces, in a headless Electron with stand-in services
and a throwaway profile:

```bash
npm run test:app
```

Screenshots of each layout land in `out/test-app/screenshots`. Name one or more files
from `test/app` to run only those: `npm run test:app -- library`.

Build a package for the platform you are on:

```bash
npm run make
```

The result lands in `out/make`.

## License

Musicalist is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

Musicalist is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.

The full licence text is in [LICENSE.txt](LICENSE.txt), or at <https://www.gnu.org/licenses/>.

## Credits

Metadata comes from the [Deezer API](https://developers.deezer.com/api), from [ReccoBeats](https://reccobeats.com), and from [MusicBrainz](https://musicbrainz.org), [AcousticBrainz](https://acousticbrainz.org) and [ListenBrainz](https://listenbrainz.org), the MetaBrainz projects, licensed under [CC0 and CC BY-NC-SA](https://musicbrainz.org/doc/About/Data_License). Cover art comes from the [Cover Art Archive](https://coverartarchive.org). Deezer data is used under the [Deezer API terms of use](https://developers.deezer.com/termsofuse). Musicalist is not affiliated with or endorsed by any of them.

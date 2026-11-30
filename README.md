<p align="center"><img src="branding/banner.svg" alt="Salon" width="640"></p>

# Salon

[Website](https://salon-player.github.io/) · [Polski](README.pl.md)

A calm music player for the living room. Salon finds music on YouTube, keeps a listening queue and plays it on the laptop or streams it to a Yamaha AV receiver on the home network. It is made for classical music, jazz and other unhurried listening rather than for parties.

Salon runs on Windows x64, macOS 12 or later (Apple Silicon and Intel) and Linux x86-64. It opens a single window built on its own copy of the [Helium](https://github.com/imputnet/helium) browser engine with the uBlock Origin component, in a profile separate from your browser. No account and no browser extension install are needed.

## Features

- **Search** by composer, work or performer, with filters for **long forms** (over 20 minutes) and **albums and playlists**. A pasted YouTube link opens the video or playlist directly.
- **Queue** with three actions on every result: play now, play next, add to the end. Albums can be played from the start or added whole.
- **Queue overview**: predicted start time of every piece, total length, end time, the longest piece, long forms, repeated pieces and the share of each channel. Reorder by dragging, shuffle or repeat.
- **Listening history** grouped by day, with the time each piece was played and how many times. Every entry can be played again, played next or added to the queue.
- **Picks up where you left off**: the queue, recent searches, the chosen output and search filter come back on the next start. A piece interrupted by closing Salon returns to the top of the queue and continues from where it stopped.
- **Settings** (the gear in the top right corner): language, theme, restoring the queue, resuming, notifications, keeping history, forgetting the saved receiver, clearing history, recent searches and saved search results.
- **Playback bar** with pause (also the space bar), previous, next, stop and seek. YouTube plays in a separate minimised player window; **Show video** brings it up.
- **System media controls**: play, pause, next and previous from the media panel of the system (MPRIS on Linux, the Windows media overlay, Now Playing on macOS) and the keyboard's media keys. Next and previous follow Salon's queue, not YouTube's suggestions. While the Salon window is in the background, a notification from Salon (with its own name and icon) shows each new piece with its thumbnail, and on Linux a button for the next one. On macOS the notification comes from the engine.
- **Output**: laptop speakers or a Yamaha receiver over DLNA. The receiver is woken up automatically, and the music reaches it as one continuous MP3 stream (44.1 kHz, 192 kb/s) across tracks.
- **Internet radio** (the **Radio** button next to the result kinds): thousands of stations from the open [radio-browser.info](https://www.radio-browser.info/) directory, found by name, city or genre, with popular stations of your country, favourite and recently heard stations. The title on air is shown and announced like a new piece. Stations play on the laptop speakers or the receiver; Salon passes their streams on, so HTTP and HTTPS stations, MP3, AAC, Ogg and Opus all work. Next leaves the radio for the queue.
- **MP3 file** playback for local files up to 64 MiB.
- Dark, light or automatic theme, in English or Polish. The language follows the system unless chosen in the settings; `SALON_LANG=en` or `SALON_LANG=pl` overrides both.

## Download

Packages for Windows x64, macOS (Apple Silicon and Intel) and Linux x86-64 are in [GitHub Releases](https://github.com/salon-player/salon/releases/latest). `SHA256SUMS.txt` lists their checksums.

1. Unpack the whole package. On Windows run `Salon.exe`, on Linux `./Salon`; the `engine` and `bridge` folders must stay next to the program. On a Mac, move `Salon.app` to Applications and open it. The app is not notarised by Apple, so the first time macOS refuses to open it: choose **Open Anyway** under System Settings → Privacy & Security.
2. Pick the audio output in the top right corner. You can try the player straight away on the **laptop speakers**.
3. Type a composer, work or performer and press Enter. The `/` key jumps to the search field.

Apart from registering its notifications on Windows (see below), Salon changes no system settings. It keeps its data in three places, shown at the bottom of the settings dialog:

| | Windows | Linux | macOS |
| --- | --- | --- | --- |
| Settings and the saved receiver (`settings.json`) | `%APPDATA%\salon-player` | `~/.config/salon-player` | `~/Library/Application Support/salon-player` |
| Queue and interrupted piece (`state.json`), history (`history.json`), engine profile | `%LOCALAPPDATA%\salon-player` | `~/.local/state/salon-player` | `~/Library/Application Support/salon-player` |
| Saved search results and the engine cache, safe to delete | `%LOCALAPPDATA%\salon-player\Cache` | `~/.cache/salon-player` | `~/Library/Caches/salon-player` |

On Linux the `XDG_CONFIG_HOME`, `XDG_STATE_HOME` and `XDG_CACHE_HOME` variables are respected. For a **portable copy**, for example on a USB stick, create a folder named `data` next to the program (on a Mac, next to `Salon.app`): Salon then keeps everything there and nothing in the user profile. `SALON_HOME` points to such a folder explicitly. Files of Salon 0.3 (the `Salon` settings folder) are moved to the new places on the first start.

To show notifications under its own name, Salon registers itself for the current user on Windows (`HKCU\Software\Classes\AppUserModelId\SalonPlayer`). To uninstall Salon, delete the unpacked folder (`Salon.app` on a Mac), the `salon-player` folders above and, on Windows, that registry key.

## First connection to a Yamaha receiver

Connect the laptop and the receiver to the same home network. On the receiver enable **Setup → Network → Network Standby → On** and **DMC Control → Enable**. For the first search switch the receiver on, click **Search network** and choose it from the list. Salon remembers the address and wakes the receiver up before the next playback. If the receiver's IP address changes, search again. If Windows asks about network access, choose the private network.

Try a short MP3 file first and a YouTube piece next. The receiver fetches the audio over HTTP when told to by DLNA, and its buffer can delay the start. If a file plays but the stream stays silent, the receiver firmware may not accept a stream of unknown length. Salon captures only its own player, so system speaker and microphone settings stay as they are. It was tested with the RX-V481 ([manual: DLNA, formats and network settings](https://europe.yamaha.com/files/download/other_assets/5/794355/RX-V481_RX-V481D_Manual_English.pdf)).

## Building

Run `python3 build.py linux` and then `./dist/linux/Salon`. The Windows version also builds on Linux with `python3 build.py windows`. The macOS app (`python3 build.py macos-arm64` or `macos-x64`) builds on a Mac, because it is copied out of the engine's disk image and signed there; the result is `dist/macos-arm64/Salon.app`. Building needs Go 1.23+ and Python 3.12+. The script downloads the pinned engine release from its publisher and verifies its SHA-256 checksum. The folders in `dist` hold the complete application.

The Go code handles the network, waking the receiver, launching the window and key-less YouTube search. `web` holds the panel with the queue, and `bridge` the player window and audio integration in the engine's private profile. Run the unit tests with `go test ./...`. On a Mac, `test/macos-smoke.sh dist/macos-arm64/Salon.app` checks that the app starts the engine with Salon's panel. The Linux integration test uses a fake receiver in a separate network namespace; see [test/README.md](test/README.md).

[GitHub Actions](https://github.com/salon-player/salon/actions/workflows/build.yml) builds all platforms on every change to `main`, in pull requests and on demand. To publish a release, raise the number in `VERSION` and push the change to `main`; after all builds pass, the workflow publishes the release with its packages.

## Code signing policy

The macOS app has an ad-hoc signature and is not notarised; the Helium engine inside it keeps its publisher's signature. Windows releases are to be signed with free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). Only binaries built by this repository's GitHub Actions workflow from the source code in this repository are signed. The bundled engine files keep their publisher's own signatures.

Team roles:

- Committers and reviewers: [Michał Mleczko](https://github.com/mleczakm)
- Approvers: [Michał Mleczko](https://github.com/mleczakm)

Every release is approved manually before it is signed.

## Privacy policy

The full text is on the website: [privacy policy](https://salon-player.github.io/privacy/), [code signing policy](https://salon-player.github.io/code-signing/).

Salon has no telemetry, no accounts and no server of its own. It connects to other systems only to do what you ask:

- **YouTube** (`youtube.com`, `ytimg.com`): searching, opening playlists, showing thumbnails and playing the pieces you choose.
- **Internet radio**: the [radio-browser.info](https://www.radio-browser.info/) directory when you open the radio or search for stations, the servers of the station you play, and station logos from their own addresses. Salon does not report plays to the directory. Stream addresses on your local network are refused.
- **Your home network**: searching for receivers (SSDP), waking the chosen receiver and streaming audio to it. Salon searches the network by itself only on the first start, when no receiver has been saved yet.

The receiver address, the settings, the queue, the listening history, favourite and recently heard stations, recent searches and saved search results are stored only on your computer, in the folders listed under [Download](#download). History can be turned off and cleared in the settings. The bundled Helium engine and its uBlock Origin component may download filter list updates on their own; see [Helium](https://github.com/imputnet/helium) for its privacy practices.

## Components and licences

- [Helium](https://github.com/imputnet/helium) with its uBlock Origin component ([source](https://github.com/imputnet/uBlock)); engine releases for [Linux](https://github.com/imputnet/helium-linux/releases/tag/0.22.5.1), [Windows](https://github.com/imputnet/helium-windows/releases/tag/0.22.5.1) and [macOS](https://github.com/imputnet/helium-macos/releases/tag/0.22.5.1). How well ads are filtered on YouTube depends on the service and the current filters. The list of Chromium components is available in the engine at `chrome://credits`.
- MP3 encoding uses unmodified [lamejs 1.2.1](https://github.com/zhuker/lamejs), based on [LAME](https://lame.sourceforge.io/). The `licenses` folder holds the licence notices and the lamejs sources.

Salon is licensed under the [GNU Affero General Public License v3.0](LICENSE).

Yamaha is a trademark of Yamaha Corporation. Salon is an independent project and is not affiliated with or endorsed by Yamaha or YouTube.

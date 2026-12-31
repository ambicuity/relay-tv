# Relay TV — native apps built 1:1 from the design prototypes

This workspace turns the two Claude Design prototypes in the parent folder into
installable apps without editing the designs:

| Design file (source of truth)  | Platforms                    | Shell                     |
| ------------------------------ | ---------------------------- | ------------------------- |
| `../Relay TV v2.dc.html`       | macOS, Windows               | Electron (`desktop/`)     |
| `../Relay TV Mobile.dc.html`   | Android, iOS                 | Capacitor (`mobile/`)     |
| `../support.js`                | all (Claude Design runtime)  | copied unchanged          |

`npm run build:www` regenerates `www/desktop` and `www/mobile` from the designs.
The only changes made to the design HTML are recorded in `www/build-manifest.json`:

1. Lucide icon URLs are rewritten from `unpkg.com` to the vendored `vendor/lucide/icons/`.
2. A `<title>`, the `__resources` map (vendored React/ReactDOM/Babel) and the
   platform shell CSS/JS are injected before `support.js`.
3. Mobile only: the viewport meta gets `viewport-fit=cover, user-scalable=no`.

The prototype UI and its runtime dependencies run offline. Connected desktop playlists make
network requests for provider catalogs, artwork and streams.

## Prerequisites

- Node 20+ (tested with Node 26), npm
- macOS/Windows packaging: nothing extra (electron-builder cross-builds the Windows installer on macOS)
- Android: JDK 21, Android SDK (`platforms;android-36`, `build-tools;36.0.0`) at `~/Library/Android/sdk`
- iOS: Xcode 16+ (not just Command Line Tools)

```bash
npm install && (cd desktop && npm install) && (cd mobile && npm install)
npm run build:www
```

## Desktop (macOS + Windows) — `desktop/`

```bash
npm run desktop:dev          # run the app from source
npm run desktop:build:mac    # dist/Relay TV-2.0.0-mac-arm64.dmg (Apple silicon), -mac-x64.dmg (Intel) + .zip each
npm run desktop:build:win    # dist/Relay TV-2.0.0-win-x64-setup.exe (installer), -win-x64-portable.exe
npm run desktop:verify       # reject unpacked apps with stale or missing runtime files
```

Start/build commands regenerate the web bundle, and completed builds verify the unpacked app.
For the credential-import repair, use the rebuilt app in `desktop/dist/mac-arm64/Relay TV.app`
(or `desktop/dist/mac/Relay TV.app` on Intel), or its matching ZIP. Old DMG/Windows installer
files were moved to `desktop/dist/previous-builds-before-provider-import/` because installer
creation did not finish in the restricted environment. See `docs/PLAYLIST-IMPORT-FIX.md`.

Notes
- The design draws a macOS "desktop scene" (a window on a desktop). Inside the app the shell pins the
  design's own full-screen state, so the design's window *is* the app window. On macOS the real
  traffic lights sit where the design draws its own (which are hidden); the sidebar's empty areas
  move the window. ⌘W / ⌘M / ⌃⌘F close, minimize and full-screen the real window (⌘W still closes
  the design's Settings window first when it has focus). In a plain browser the design still shows
  its desktop scene unchanged.
- The design's shortcuts are bound to ⌘. On Windows the shell maps **Ctrl+key → ⌘key**,
  **Ctrl+Shift+key → ⌃⌘key** (Full Screen, Show/Hide Sidebar) and **Ctrl+Alt+I → ⌥⌘I** (Customize Home);
  the Windows build is frameless, so Ctrl+W closes, Ctrl+M minimizes, Ctrl+Shift+F toggles full screen.
  Windows also keeps the design's visible window controls, wired to the real OS window.
- The native menu deliberately leaves ⌘W, ⌘M, ⌘0, ⌃⌘F, ⌥⌘I, ⌘, … to the design. ⌘Q quits.
- Use the **arm64** build on Apple-silicon Macs. The x64 build is for Intel Macs; on Apple silicon it runs
  under Rosetta and macOS shows a "Support Ending for Intel-based Apps" notice.
- macOS builds are signed with the "Developer ID Application" certificate in the login keychain, under the
  hardened runtime. To notarize too (without it macOS blocks the downloaded app), store a profile once with
  `xcrun notarytool store-credentials relay --apple-id <Apple ID> --team-id <Team ID>`, then build with
  `APPLE_KEYCHAIN_PROFILE=relay npm --prefix desktop run build:mac`. Windows builds are unsigned.
- `desktop/packaging/` holds the icon, the entitlements and the hook that bundles checksum-pinned, native
  ffmpeg/ffprobe for each platform.

## Mobile (Android + iOS) — `mobile/`

```bash
npm run mobile:sync                 # copies www/mobile into both native projects
npm run mobile:build:android        # android/app/build/outputs/apk/{debug,release}/
npm --prefix mobile run open:ios    # opens ios/App in Xcode (build & run from there)
```

Notes
- The design draws a 402×874 iPhone mock-up. `shell/mobile-shell.css` removes the bezel and lets
  the screen fill the device; `shell/mobile-shell.js` hides the OS system bars (the design has
  its own status bar / home indicator) and maps Android **Back** onto the design's navigation
  (closes alerts → menus → player → detail → settings sub-pages → pushed screens → returns to Home,
  then exits).
- Android: portrait-locked, min SDK 24, target SDK 36. The release APK is unsigned; sign it with
  your keystore before distribution (`apksigner`). VPN tunnels through the official WireGuard
  app (install it, import the Relay configuration as the “Relay TV” tunnel); see Settings ▸
  Network ▸ VPN. iOS/tvOS still need the Xcode wiring in [docs/IOS-VPN-WIRING.md](docs/IOS-VPN-WIRING.md).
- iOS: project generated with Swift Package Manager (no CocoaPods needed). Needs Xcode to build;
  this machine only has Command Line Tools, so it has not been compiled here.

### Video engines and refresh rate — `shell/native-video.js`, `shell/frame-rate.js`, `shell/video-settings.js`

Settings ▸ Video player (Playback on computers and TVs) offers the engines a device has. **Automatic** is the default.

| Device | Engines | Refresh-rate matching |
|---|---|---|
| Android phone and TV | WebView, Media3 (`RelayVideoPlugin.java`) | the screen's own modes |
| iPhone | WebKit, VLC (`RelayVideoPlugin.swift`) | no: iOS offers no control |
| macOS, Windows | direct, FFmpeg conversion | in full screen (`desktop/display-rate.cjs`) |

The native engines draw behind the page, which opens a hole where the picture is. `create()` returns an element that
behaves like the `<video>` the player drives, so controls, subtitles, resume and Trakt are the same code.

Before the first iPhone build run `npm run ios:vlc`: it downloads VideoLAN's MobileVLCKit (230 MB), checks it and keeps
the 75 MB the app needs in `mobile/ios/VLC` (git-ignored). VLCKit is LGPL 2.1; the app shows the notice in Acknowledgements.

## First run — `shell/onboarding.*`, `shell/library-state.js`

On first launch (per install) the app shows a first-run experience in the design's own language:
**Welcome** → **Add your first playlist** → the design's own Add Playlist sheet → **You're ready to
watch**. A playlist is required (there is no skip); cancelling the sheet returns to the playlist
step and Android Back steps backwards.

The prototypes ship pre-filled with demo data (a "Home Fiber" playlist list, favourites, downloads,
recordings and a demo "TV Guide sync failed" toast). A real install starts from nothing, so when the
import completes the shell keeps **only the playlist the user added** and clears those demo lists
and the demo toast, and it re-applies that saved state on every launch (`localStorage`
`relay.library.v1`). Mobile playlist names and the picker now restore from this saved library,
including replacement imports. Mobile content remains the prototype's placeholder catalog;
connected desktop playlists use the imported provider catalog. Desktop favourites, watchlist and
supported interface preferences persist locally and survive same-account provider refreshes.
Replacing the provider account resets account-specific library choices.

The current Apple Silicon macOS app was manually reviewed and corrected on 2026-10-21.
See [the fix report](docs/MACOS-FIXES-2026-10-21.md) for the exact artifact, checks and remaining
limits. Downloads, DVR and backup are unavailable in
this desktop build; their screens explain the limitation. VPN connects on desktop through the
system WireGuard tools when installed (`brew install wireguard-tools` on macOS); without them
Relay follows the device connection like before. The mobile tunnel plugins are still to come.

To replay the first run: macOS **Help ▸ Show First-Run Setup Again** (this also clears the saved
library), clear the app's data on Android, or run `__relayOnboarding.reset()` in DevTools.

## Connecting a real playlist — `shell/provider-client.js`, `desktop/provider.cjs`, `shell/live-data.js`, `shell/player.js`

The desktop, mobile and browser apps connect to a real Xtream Codes provider through the design's own Add Playlist sheet:

- **One client**: `shell/provider-client.js` is the only Xtream Codes implementation. The browser
  runs it with `fetch`, Android/iOS with CapacitorHttp, Electron's main process with `net.fetch`
  (loaded from the staged `desktop/www/shell/` copy, so packaged apps carry the same code) and the
  verification script with Node. Catalog requests allow 5 minutes: complete series lists of large
  providers have taken over two minutes to download.
- **Import**: the sheet's "Importing" step sends the server, username and password (or a full
  `get.php` link, which the M3U type accepts) to the provider layer, which validates them
  (`player_api.php`), downloads the catalog (live categories and channels, movie and series
  categories and their complete lists) and caches it in the app's protected local storage. The
  sheet's progress waits for the real import; its "Playlist Added" line shows the real totals.
  Wrong credentials, plain (non-Xtream) M3U links and playlist files close the sheet with the
  design's own alert explaining what is supported.
- **Credentials** are stored encrypted with the OS keychain (Electron `safeStorage`); imports fail
  if secure storage is unavailable. Credentials and their catalog commit atomically in `provider.json`,
  with read compatibility for the older separate `catalog.json` cache. The provider
  is contacted with a player-style User-Agent (`RelayTV/2.0`), which some providers require.
- **Data**: `scripts/build-www.mjs` applies recorded hooks to the desktop design's logic
  (listed in `www/build-manifest.json`), so with a connected playlist the design reads real channels,
  categories, series, movies, heroes and counts; with no playlist the original demo literals remain.
  `shell/boot.js` loads the cached catalog before the design starts; `shell/live-data.js` maps it.
  Missing/corrupt native caches show an empty library and reconnect prompt rather than demo titles.
- **Playback**: `shell/player.js` mounts a real `<video>` inside the design's player, fed by
  `mpegts.js` over the app's same-origin stream proxy (`app://relay/stream/live/<id>`). Pause/close
  follow the design's own state (Space, Esc). The scrubber publishes real progress and only seeks
  when the user moves it (long titles previously snapped back to 0). Mobile/browser builds try the provider's HLS URL
  natively when the account advertises `m3u8` and fall back to the MPEG-TS stream through
  `mpegts.js` if that fails (some providers advertise HLS but serve raw TS at the `.m3u8` URL).
  The desktop provider parses the cached account file once per on-disk version, not per stream request.
- **Refresh**: Settings ▸ Playlists ▸ **Refresh now** (desktop) and the playlist page's Refresh now
  (mobile) re-import the connected playlist with its stored credentials and reload; the row's hint
  shows the real import time. A cached catalog whose lists are shorter than its counts (older builds
  cached category samples) is treated as unloadable, so the app asks to reconnect instead of
  silently showing a partial library.
- **Guide data**: `shell/epg.js` asks the provider for each listed channel's full-day table
  (`get_simple_data_table`, one request per channel through the shell's `epg.get`, cached per
  account, two in flight, failed lookups retried after 20 s) and writes real now/next/progress into
  the channel objects the design renders; gaps around the listed programmes get "No guide data"
  blocks so rows are never blank. The guide axis and "now" marker follow the wall clock instead of
  the demo's fixed 3:40. (This provider's short EPG starts hours ahead of the current programme.)
- **Artwork**: posters and backdrops use the provider's cover URLs (`art` on every title), falling back
  to the design's placeholder gradient when a title has none.
- **Movies / Series**: with a playlist connected these sections open as the same category grid as
  Live TV (real title counts, adult categories hidden); choosing a category lists its titles with a
  "Categories" chip to return. Live TV cards show real channel counts.
- **Media engine** (desktop): `desktop/media.cjs` learns each title's real audio/subtitle tracks,
  duration and codecs with the bundled `ffprobe` run on the first megabytes of the stream as they
  flow to the player (a tee to a temp file), so no second provider connection is opened; a direct
  probe is only the fallback when nothing is playing. Natively decodable media streams through untouched; a
  chosen audio track, an audio codec Chromium cannot decode (AC3/E-AC3/DTS…) or MPEG-2 video goes
  through the bundled `ffmpeg` (video copied, audio to AAC) as fragmented MP4 or MPEG-TS. The
  player's language button lists the title's real tracks; switching restarts from the same position.
  Player controls act on the real media: elapsed/remaining labels come from the probed duration,
  skip back/forward moves by the preferred seconds on that timeline, the quality/audio tags reflect
  the real resolution and channel layout, CC attaches the title's text subtitle track as WebVTT
  (`app://relay/subs/…`, ffmpeg-extracted; the demo caption line never shows), and PiP uses the
  browser's picture-in-picture. The design computes transport buttons (skip back, play/pause, skip
  forward; previous/next channel for live) but never draws them, so `shell/player.js` renders them
  as a glass bar above the scrubber from the design's own `playerBtnsL` values; the bar hides with
  the other controls. Back (⌘[, the toolbar arrow, a three-finger trackpad swipe, the Windows back
  button) closes an open player first, like Esc. On accounts that allow one connection the panel
  keeps counting a stream (or a probe) for a few seconds after it closes and answers the next request
  with HTTP 406, so the proxy polls the account until it reports no active connection (up to 8 s)
  before opening a stream and retries a refused request (403/406/429/503) for a few seconds;
  live channels are never probed up front (mpegts.js plays them natively and the player retries
  through the remux path once if native playback fails); a failed VOD probe is retried only after 30 s.
- **Storage** (Settings ▸ General ▸ Clean up storage): real sizes of the browser cache, guide cache and
  the account catalog; cleaning never removes the connected account.
- **Browse/search**: movie and series browse pages show 60 titles; catalog-wide search shows
  20 results per page with full matching counts. Actions carry provider IDs into playback.
- **Series/mobile/browser**: real mobile/browser imports, protected account storage and real
  series seasons/episode playback are implemented. See [provider completion](docs/PROVIDER-COMPLETION.md)
  for platform constraints, verification results and the safe `npm run provider:check` command.
- **Player controls** (`shell/player-ui.js`, `shell/player-ui.css`, `shell/player-prefs.js`, `shell/subtitles.js`,
  `shell/player-cast.js`): one overlay serves the desktop player and the mobile portrait and landscape
  players (the landscape box is sized from the viewport, so it fills any phone). `shell/player.js` exposes
  the engine as `window.__relayPlayer` (rate, aspect, brightness, volume, lock, tracks, info, events) and
  the overlay only uses that API and the designs' own state, so the two can evolve independently.
  - *Back / pause / skip*: Esc, ⌘[, the toolbar arrow, swipes and the Android Back button close the
    player; Space / tap pauses; ←/→, the transport bar, the landscape buttons and a **double-tap on the
    left or right third** skip by the preferred seconds (live: previous/next channel). A horizontal swipe
    scrubs movies and series; the portrait player has a draggable scrubber.
  - *Brightness / volume*: swipe (or scroll with the mouse wheel) vertically on the **left half** for
    brightness and the **right half** for volume, with an indicator. ↑/↓ change the volume on movies and
    series (on live TV they zap channels, as designed). iOS leaves the hardware volume in charge.
  - *Lock*: the lock button (or `L`) puts a layer over every control and swallows taps, keys and Back;
    tapping it peeks the unlock button. Controls fade out while locked.
  - *Playback speed* 0.5×–2× for movies and series (live TV stays at 1×); *aspect ratio* Fit / Fill /
    Stretch / 16:9 / 4:3 / Zoom; both are in the settings panel and on `<` `>` / `A`.
  - *Subtitles*: embedded text tracks (desktop: extracted by ffmpeg; mobile: whatever the WebView exposes),
    a size stepper (`::cue`), a preferred language, and **OpenSubtitles**: the panel hashes the file
    (first/last 64 KB through the proxy; on a single-connection account the title search is used when the
    ranged reads are refused) and searches by title/season/episode, ranks exact hash matches first,
    downloads the SRT and attaches it as a WebVTT track. OpenSubtitles requires a free API key
    (opensubtitles.com/consumers): bake one in with `RELAY_OPENSUBTITLES_API_KEY=… npm run build:www`
    or paste it in Player ▸ Subtitles; signing in (also from Settings ▸ Network ▸ Subtitle provider) raises
    the download quota. Requests leave the renderer only through an allow-listed main-process fetch.
  - *Audio tracks*: the title's real tracks on desktop (ffmpeg remux, restarting from the same position),
    the element's `audioTracks` where the WebView exposes them on mobile.
  - *Deinterlacing* (desktop): Auto (the probe's `field_order`), On (also live TV) or Off; the picture is
    re-encoded by ffmpeg with `yadif` (`?deint=1` on the stream URL).
  - *AirPlay / Cast*: the AirPlay picker on WebKit, the Remote Playback API on Chromium/Android; where the
    platform has neither (Electron, most Android WebViews) the button says so instead of pretending.
  - *Media information* (`I`): engine (direct / remux / transcode / mpegts / HLS), container, codecs,
    resolution, frame rate, interlacing, audio, subtitles, buffer, measured and nominal bitrate, dropped
    frames, plus Copy Stream URL (includes the playlist credentials) and Picture in Picture.
  - *Full screen* is one button whose label follows the real state: the Electron window (`F`, ⌃⌘F, the
    More menu, double-click), the browser Fullscreen API on the web, portrait ⇄ landscape on phones.
  - Preferences (aspect, brightness, volume, subtitle size/language, deinterlace, OpenSubtitles key) persist
    per device in `relay.player.v1`; speed resets with the app. Keyboard help is in the panel's Keys tab.
- **Not yet**: general M3U parsing and DVR/download implementations; Chromecast through Google's Cast SDK
  (only the standards-based Remote Playback API is used).

Live checks (network, real credentials; one concurrent stream allowed by the provider):

```bash
npm run provider:check                    # authenticates on every server URL in docs/url_connection.rtf
npm run provider:check -- --full          # + complete catalog, series details and a sample of each stream kind per server
RELAY_LIVE=1 npm run test:live            # the macOS app end to end; reads docs/url_connection.rtf, or
RELAY_LIVE=1 RELAY_XTREAM_URL=http://host RELAY_XTREAM_USER=… RELAY_XTREAM_PASS=… npm run test:live
```

The live suite needs the account's only stream slot: close the app (or stop playback in it) while
`test:live` runs, otherwise the playback tests fail at the provider rather than in the app.
`provider:check` (`scripts/check-provider.mjs` on `scripts/provider-verify.mjs`) prints redacted
JSON only (no URLs or credentials) and exits nonzero unless every server verifies. Set
`RELAY_XTREAM_URL/USER/PASS` to check a server that is not in the document.

`docs/url_connection.rtf` is git-ignored; never commit provider credentials.

## Tests — `tests/`

The same feature flows (`tests/flows/desktop.ts`, `tests/flows/mobile.ts`) run on every host:

```bash
npm run test:unit       # rebuild bundles; local provider, shell, design-logic and packaging regressions
npm run test:web        # both designs in Chromium (1440×900 and 412×915)
npm run test:electron   # the packaged desktop app, launched by Playwright
ANDROID_TESTS=1 npm run test:android   # the Android app on a running emulator/device
RELAY_LIVE=1 npm run test:live          # the macOS app against the real provider (see above)
```

Every flow fails on any console error, page error or failed network request. The first-run flows
(`tests/flows/onboarding.ts`) run on every host as well; the feature flows start from the design's Home.
The first-run import flows use the Playwright server's deterministic provider fixture on every host (browser, Electron, Android); `test:live` checks actual imports.

See `docs/AUDIT.md` for the architecture review, fixes and current verification limits.

Android emulator used here: `avdmanager create avd -n relay_api35 -k "system-images;android-35;google_apis;arm64-v8a" -d pixel_7`.

See `docs/PARITY.md` for the feature-by-feature parity record and verification results.

## New shell modules (gap-closure work)

Small, dependency-free modules in `shell/`, each wired into the desktop, mobile
and TV bundles and covered by `tests/unit/*.test.cjs`:

- **Guide reminders** (`shell/reminders.js`, `window.__relayReminders`): per-playlist
  reminder list with due computation and once-only firing (survives restarts);
  UI layers subscribe via `onChange({ type: 'fired' })`. Needs a guide-row
  button in the design to be user-visible.
- **Sleep timer** (`shell/sleep-timer.js`, `window.__relaySleepTimer`): countdown
  presets plus end-of-episode mode; expiry stops the player (releasing
  single-connection slots). Needs a player-panel entry point.
- **Search filters** (`shell/search-filters.js`, `window.RelaySearchFilters`):
  `genre:` / `year:` / `rating:` / `kind:` query tokens, now applied by
  `shell/live-data.js` search (plain queries keep exact legacy order and are
  case-insensitive). Includes a guide-programme index (`shell/epg.js` `find`)
  whose matches appear as a Guide group of tune-in rows.
- **Kids-profile search enforcement** (`shell/live-data.js`): a children's
  profile searches only its own categories, including guide rows (adult and
  non-kids categories never resolve).
- **Plex, Jellyfin and Emby** (`shell/media-server.js`, `media-jellyfin.js`, `media-plex.js`; types and
  Plex's code sign-in in `shell/playlist-types.js`; desktop glue in `desktop/media-source.cjs`): movies and
  series of the viewer's own server, in the app's catalog shape. Titles keep numeric ids; `catalog.refs`
  maps them to the server's own. Passwords are never stored, only the session, with the account's
  credentials. The servers' live TV is not imported. `node scripts/media-verify.mjs` checks a real
  Jellyfin (the public demo, or `RELAY_MEDIA_URL/USER/PASS`); Plex and Emby are tested against
  `tests/fixtures/media-servers.mjs`.
- **Generic M3U parser** (`shell/m3u.js`, `window.RelayM3U`): `#EXTM3U`/`#EXTINF`
  into the app's exact Xtream catalog shape; output passes the app's own
  `validCatalog` check. Foundation for the plain-M3U import step.
- **Multi-playlist registry** (`shell/playlists.js`, `window.__relayPlaylists`):
  saved playlists (Xtream + M3U), active selection with fallback, per-playlist
  `scopeKey()` for favourites/progress/reminders. Every successful import is
  recorded from `shell/import-hook.js` (registry failures never fail imports).
  Catalog switching on selection is still open.
- **DVR timer schedule** (`shell/dvr-timers.js`, `window.__relayDvrTimers`):
  one-shot/daily/weekly timers, recurrence expansion, overlap/conflict
  detection and a schedule view. The capture engine is still open.
- **Because-you-watched recommender** (`shell/recommend.js`,
  `window.RelayRecommendations`): genre/title-word/category scoring with reason
  lines, kids-profile filtering. Needs a Home-row slot in the design.
- **Playlist health** (`shell/playlist-health.js`): account status, expiry,
  counts, last refresh and storage shaped into rows plus a headline and
  `needsAttention` flag. Needs a settings-screen slot.
- **VPN kill-switch loop closed** (`shell/player.js`): a stale `'vpn'` error no
  longer lingers over auto-resumed playback after the tunnel reconnects
  (regression-tested).

Verification here: `npm run test:unit` (new modules: reminders, sleep-timer,
search-filters, m3u, playlists, dvr-timers, recommend, playlist-health, plus
live-data/epg/player integration tests). The 7 remaining failures are the
pre-existing sandbox `listen EPERM` localhost restrictions, unrelated to these
changes. Visible UI for reminders/sleep/health/DVR/recommendations needs
design-template work; catalog switching, Stalker, capture engine, Chromecast,
tvOS/Fire TV, cloud sync, auto-update/crash reporting and i18n need native
toolchains, hardware, backends or store access.

# Localify

A local-first music player for Linux: search, play and keep your music on your own
disk. It is built on [Lux](vendor/lux) — a native GTK3 + WebKitGTK window, a
LuxScript backend and a single native binary. Audio is played by a **native engine**
(miniaudio + ffmpeg, `src/audio_engine.cpp`), the library lives in SQLite, and songs
are resolved with YouTube Music, MusicBrainz and yt-dlp.

## Features

- **Library** — songs, albums, artists, liked songs, playlists, listening history and
  statistics, with one folder per song.
- **Playback** — a user queue on top of the context queue, shuffle, repeat, gapless,
  crossfade, 10-band equalizer, sleep timer and optional volume levelling
  (EBU R128, -14 LUFS, off by default; files are never changed). Songs that cannot be
  played are skipped.
- **Downloads** — a view with what is in progress and what failed, why it failed, and
  how to fix it: retry or choose another video.
- **Audio editor** — *simple* mode: drag the start, the end and the fades, trim
  silence, level the volume or make a ringtone. *Advanced* mode: cut, copy, paste,
  split, silence and effects on a selection. The original audio is kept and can be
  restored.
- **Trash** — deleted songs and downloads can be restored for 7 days
  (*Settings › Storage*).
- **Playlists** — sorting, export, and import of public YouTube Music and Spotify lists.
- **Lyrics** from LRCLIB.
- **Languages** — English, Spanish, Italian, French and German.
- **Personal server** (optional) — syncs your library and playback between your devices.

## Requirements

- `libgtk-3-dev` and `libwebkit2gtk-4.1-dev` (or `-4.0-dev`) to build.
- **ffmpeg** in the PATH: it decodes everything that is played.
- **yt-dlp** in the PATH to download songs.
- **ffprobe** to verify downloads and measure edited audio (it comes with ffmpeg).
- If YouTube asks for verification, set up cookies in *Settings › Downloads*.

## Build and run

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j$(nproc)
./build/localify                        # packaged: app/ is embedded in the binary
(cd app && ../build/vendor/lux/lux .)   # dev: reads app/ from disk, hot-reloads on save
```

## Where the data lives

Everything is under `$XDG_DATA_HOME/lux-desktop/localify/` (usually
`~/.local/share/lux-desktop/localify/`). The packaged binary extracts its resources
there on every start; the database is `data/localify.db`. Music goes to the library
folder, `~/Music/Localify` by default, which can be changed in Settings. In dev mode the
database is in `app/data/`, which git ignores and the build never embeds.

## How it works

- **Audio engine** (`src/audio_engine.cpp`): ffmpeg decodes to f32 PCM through a pipe
  into a ring buffer per voice; the audio thread mixes two voices and applies gain,
  equalizer and volume without allocating, locking or doing I/O. The engine does not
  know the queue: the backend gives it the current song (`audio.load`) and the next one
  (`audio.preload`) and receives events (`handoff`, `ended`, `error`).
- **Backend** (`app/*.lux`): the only owner of the player state. `queue.lux` holds the
  queue, `motor.lux` drives the engine, `downloads.lux` runs yt-dlp, `scoring.lux`
  matches videos to songs, `volumen.lux` measures loudness, `papelera.lux` is the trash
  and `editor.lux` saves edited audio.
- **Frontend** (`app/public/src/`): plain ES modules with no bundler. Commands go to
  `/api/invoke` with `fetch`; events arrive over SSE (`/api/events/stream`). Texts are in
  `i18n/<language>.js`, and all the files must have the same keys.

## Tests

```bash
cmake --build build --target audio_engine_test app-headless
ctest --test-dir build -j4       # everything below
./build/audio_engine_test        # the mixer, without a sound card
python3 tests/e2e_audio.py       # backend + engine + SSE
python3 tests/regresiones.py     # queue, library, trash, editor, volume, downloads
node tests/editor-modelo.mjs     # the editor's audio model
node tests/i18n.mjs              # every language has every text
node tests/ui.mjs                # the interface in headless Chromium (CHROME=/path)
```

They use temporary directories and make no sound. The `tests/*.sh` scripts cover
playlists, covers and syncing. `app-headless <app-dir> [port]` starts the server and the
engine without a window (`LUX_AUDIO_NULL=1` for no sound).

## Serverify (optional personal server)

Localify works offline and on its own. You can also link your devices to a server of your
own: it syncs your library, playlists, liked songs, history, profile and playback, which
runs on one device and is controlled from all of them. **The server never downloads
anything**; the audio is uploaded by the devices. It is another Lux app
([server/server.lux](server/server.lux)):

```bash
cd server && JWT_SECRET=<long secret> ../build/vendor/lux/lux server.lux
```

It listens on port 8787 and prints the linking code in its log on start
(`SERVERIFY_CODE` sets a fixed one, `SERVERIFY_HOST` limits the interface). Data is stored
in `server/data/`. There is no TLS: put it behind a proxy if it leaves your network.

---

# The Lux Desktop skeleton

An Electron/Tauri equivalent built on [Lux](vendor/lux) — a native GTK3 +
WebKitGTK window instead of a bundled Chromium, LuxScript instead of Node,
and a build that produces **one native binary**: compile it, run it, the
window opens. Nothing to install alongside it, no runtime to ship
separately, no crate tree to download.

Lux is vendored as plain source under `vendor/lux/` (copied in, not a git
submodule — no network access needed to build this project once it's
checked out) and used as a library, with one small, documented addition: a
`window` module (`vendor/lux/src/lux_script/modules/window.cpp`) using
Lux's own drop-in module mechanism, purely so window title/size can be
declared from LuxScript itself instead of from CMake or C++. Nothing about
how Lux itself works is changed.

## Where you work

**`app/`** — that's it. `app/app.lux`, `app/templates/`, `app/public/`, and
any other `.lux` file you want; Lux compiles a whole directory tree, order
does not matter. `CMakeLists.txt` never needs to change for anything that
happens inside `app/`.

## How it works

1. **Write the app** in `app/` — LuxScript, the same language and template
   engine as any other Lux project. Window title/size go in `app.lux`'s own
   `window:` block (see below), not in CMake.
2. **Build**: `cmake --build build`. At build time, `respack`
   (`tools/respack/`) embeds `app/`'s whole contents into the binary as byte
   arrays — no external files, no assets folder to keep next to it.
3. **Run `./build/localify`.** At startup it extracts its own embedded files into
   a throwaway temp directory, compiles them through Lux's own compiler
   (`lux_script::compile`, the exact same one `lux` itself uses), starts an
   HTTP server bound to `127.0.0.1` on a random free port — nothing outside
   the machine can ever reach it — and opens a native window pointed at it.
   The page just does `fetch()` against the app's own routes; that loopback
   HTTP call *is* the whole "IPC bridge", nothing extra to learn. Closing
   the window (or `CTRL+C`) shuts the server down and deletes the temp
   directory.

## The window: block

```lux
import window

app:
    name      "My App"
    templates "./templates"
    static "/static" -> "./public"

    window:
        title     "My App"
        width     800
        height    600
        resizable true
        devtools  false     # true opens WebKit's inspector
        icon      "./icon.png"   # path relative to the app's own directory
```

Exactly the same mechanism `sqlite: { file, pool }` already uses for its own
config — `import window` marks it active, and the block's keys get
validated and read by the module itself. If the block (or the whole
`import`) is missing, sensible defaults apply (1024x768, resizable, no
devtools, no icon) and the window falls back to `app: name` for its title.

## Controlling the window from a route

Same `import window`, now called from inside a handler — the window is the
same process, so this is a plain function call:

```lux
post endpoint("/minimize"):
    window.minimize()   # also: .restore()
    return status(204)

get endpoint("/pick-file"):
    string path = await window.open_file()      # "" if the user canceled
    return { "path": path }
```

`open_file`/`save_file` open a native GTK file chooser and need `await`:
showing a dialog and waiting on the user is an unbounded wait, so they run
on Lux's shared worker pool instead of the event loop thread.

Anything else in the `window` module (title, maximize, fullscreen,
notifications, clipboard, menu, tray) is a no-op here: this app never used
it, so the runtime doesn't wire it.

## Build

Needs `libgtk-3-dev` and `libwebkit2gtk-4.1-dev` (`-4.0-dev` on an older
distribution) — the only things not already vendored. Everything Lux itself
needs (llhttp) is vendored inside `vendor/lux/third_party/`.

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j$(nproc)
./build/localify        # the packaged binary -- respack embeds a snapshot of app/
(cd app && ../build/vendor/lux/lux .)   # dev mode -- reads app/ live, hot-reloads on save
```

## Installing it as a real app

```bash
./build/localify --install-desktop
```

Writes a `.desktop` launcher into `~/.local/share/applications/` (and the
window's icon, if it has one, into the standard
`~/.local/share/icons/hicolor/256x256/apps/` theme location) pointing at
this exact binary's own path — the app then shows up in the normal
application menu/launcher like anything installed through a package
manager. Never run automatically: it's the one thing in this whole project
that writes outside its own directory, into the desktop environment
itself, so it only happens when asked for by name.

## Window size is remembered

Resizing the window and reopening the app later restores that size —
saved to `~/.cache/lux-desktop/<app-id>.geometry` (a plain `WIDTH HEIGHT`,
nothing fancier) right as the window closes, and read back before the next
one opens. The `window:` block's `width`/`height` are the first-launch
default, not something the window snaps back to on every run.

## Dev mode

`cd app && ../build/vendor/lux/lux . --port 8787` serves the app with hot reload and no
native window; open `http://127.0.0.1:8787`.

## What this is not (yet)

- **Linux only**, same as Lux itself (epoll, `sendfile(2)`, `SO_REUSEPORT`).

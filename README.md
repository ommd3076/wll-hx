# wxll.hx

wxll.hx is a full-screen camera instrument. It shows the camera picture through one of three print looks (stipple, risograph, cyanotype) drawn on the graphics card. Optional face tracking changes the grain around a face. Optional sound reacts to the microphone.

Status: Linux kiosk-ready (not hardware-tested on Raspberry Pi).

The app is plain JavaScript modules with no framework and no build step. A small Python server, using only the standard library, serves the files on 127.0.0.1 and stores settings and presets.

## Try it on a normal computer

You need Python 3.11 or newer and a browser with WebGL (Chrome or Edge).

1. Fetch the vendor files once, with internet access (see the next section).
2. From the project folder, run `python -m server`. Use `--port 0` for a free port, or `--state-dir DIR` to choose where settings are stored.
3. Wait for the line `listening on http://127.0.0.1:8137`.
4. Open that address in the browser and allow the camera.
5. Press Escape to open the settings panel, H for the readout, M for the face mesh, and the left and right arrows to change effect.
6. Stop the server with Ctrl+C.

On Windows, the settings are stored in `%LOCALAPPDATA%\wxll-hx`. On Linux they are stored in `~/.local/state/wxll-hx`.

## Hand window

Hold up both hands with the thumb tips (landmark 4) and index tips (landmark 8) visible. The four tips form a window. The index tips are paired with each other and the thumb tips with each other, and the order is changed only when the pairing would cross. Inside the window the chosen effect is drawn; outside it the plain camera picture is shown. The window follows the hands, stretches and tilts, and can become a very thin strip. When the hands are lost, the last window is kept for 300 ms, then the whole picture is the plain camera. With no hands, the picture is the plain camera.

- `effectArea`: `window` (default) applies every effect only inside the window. `full` applies it to the whole picture, as before.
- `handLines`: on by default. Shows thin white lines between the four corners, a thin green hand skeleton and small red dots on the landmarks.
- `thermal` is a new effect: brightness is mapped to green, yellow, orange, red and magenta.
- The mirror setting also mirrors the window, so it always sits on the same part of the picture as the hands.

The hand model is `models/hand_landmarker.task` (MediaPipe HandLandmarker, float16, version 1). It is fetched with `python scripts/fetch_vendor.py` and pinned in `vendor/manifest.json` like the face model. If it is missing or changed, the page shows "Hand window off" and the camera picture is shown; every effect still works and face tracking is not affected.

## Vendor files and licence

Face tracking uses `@mediapipe/tasks-vision` 1.5.0 and the MediaPipe FaceLandmarker model (float16, version 1). Hand tracking uses the MediaPipe HandLandmarker model (float16, version 1) from the same package. Both are pinned in `vendor/manifest.json` with an exact size and SHA-256 for each file. The tarball is checked against the registry's sha512 integrity value before anything is extracted.

Run once, with internet access:

    python scripts/fetch_vendor.py

Check later, without internet:

    python scripts/fetch_vendor.py --check

The files are written to `vendor/files/` (about 18 MB, ignored by git). Sizes: the bundle 168 KB, the wasm loader 345 KB, the wasm module 13.8 MB, the face model 3.8 MB, the hand model 7.8 MB, and the licence text 12 KB.

Licence: `@mediapipe/tasks-vision` is Apache-2.0 (copied to `vendor/files/tasks-vision/LICENSE`). The manifest also records Apache-2.0 for the model; that value was taken from the MediaPipe distribution and not checked separately. Nothing is downloaded when the app runs. If a vendor file is missing or changed, the server refuses to serve it, the page shows "Face tracking off", and every effect still works.

## Kiosk install (Raspberry Pi OS or Debian)

    sudo apt install chromium
    sudo bash kiosk/install.sh --dry-run          # shows what would change, changes nothing
    sudo bash kiosk/install.sh                    # installs to /opt/wxll-hx and enables the service
    sudo systemctl start wxll-hx
    sudo bash kiosk/install.sh --uninstall        # removes the service, the files and the policy

Options: `--port N` (default 8137), `--dest DIR` (default `/opt/wxll-hx`), `--user NAME` (default the account that ran sudo).

The installer refuses, before changing anything: a `--dest` of `/`, any `--dest` with `..`, the source checkout itself, a folder inside it, or a folder that contains it (symlinks are resolved). An existing non-empty folder is used only if it holds the marker file `.wxll-hx-install` written by an earlier install. Program files stay owned by root and are readable by everyone. Only folders the installer creates get the user as owner (for example `~/.local/state/wxll-hx`).

It writes a Chromium managed policy to `/etc/chromium/policies/managed/` that allows the camera and microphone for exactly `http://127.0.0.1:<port>`. It may append the word `consoleblank=0` to the boot command line. The marker records whether this installer added it. Uninstall removes only that word, wherever it is on the line, and keeps the backup `cmdline.txt.wxll-hx.bak`. If the installer did not add the word, uninstall leaves the boot line alone. Running install again changes nothing more. `DESTDIR` is a prefix for every system path, used by the tests. Uninstall keeps the state folder with your settings.

The service starts after the desktop (`graphical.target`, `display-manager.service`). The launcher detects the display itself: `WAYLAND_DISPLAY` or `DISPLAY` from the environment, otherwise a Wayland socket in `XDG_RUNTIME_DIR` or an X11 socket in `/tmp/.X11-unix`. It waits up to 60 seconds. If neither appears it exits with an error and systemd tries again. `PrivateTmp` is not set, because it would hide the X11 socket.

The unit runs as an ordinary user with `ProtectSystem=strict`, a read-write path only for the state folder, and `NoNewPrivileges`. It restarts on failure. `kiosk/start.sh` waits for `/healthz`, opens Chromium at `http://127.0.0.1:<port>/`, and stops both processes when either one stops.

## Settings and presets

Settings are one list of named values, defined once in `server/schema.py`. The page reads that list from `GET /api/state`. Examples: `mirror`, `showHud`, `faceTracking`, `faceDetail` (0 to 1), `audioReactive`, `currentEffect` (stipple, risograph or cyanotype), `dotSize` (2 to 24), `density`, the ink, paper and tone colours, `exposure`, `contrast`, `grainAmount`.

Unknown keys, wrong types, booleans given as numbers, NaN and infinity are refused with 400.

Presets store a full copy of the settings under a name of 1 to 40 letters, digits, spaces, dashes or underscores. There can be 50 presets. Saving, applying and deleting each check a revision, so two open windows cannot overwrite each other silently: the second one gets a 409 and the newer state.

## Keys

- Escape: open or close the settings panel
- H: show or hide the readout
- M: show or hide the face mesh
- Left and right arrows: previous or next effect

The other keys do nothing while a field or slider has focus; Escape always works. Tab keeps its normal meaning.

## Privacy

Camera pictures and sound never leave the machine. They are not stored, not written to disk and not sent over the network. The server listens on 127.0.0.1 only. The page makes no requests to other hosts. Settings and presets are the only data written to disk.

## Guarantees and the test for each

- Only 127.0.0.1 or localhost answers; other host names get 403. Test: `tests/server/test_api.py::test_wrong_host_is_refused_everywhere`.
- Writes need a JSON content type and a same-origin Origin. Test: `test_writes_need_json_content_type`, `test_cross_origin_writes_are_refused`.
- Concurrent writers with one revision: exactly one wins. Test: `tests/server/test_store.py::test_eight_writers_with_one_revision_only_one_wins`.
- A new database is created once, even when eight processes start together. Test: `test_first_open_race_creates_one_schema_and_one_settings_row`.
- A crash at any named point leaves a complete state. Test: `tests/server/test_crash.py`.
- Random kills during writes never lose an acknowledged save. Test: `test_random_kills_during_writes_keep_every_acknowledged_save`.
- Tampered or missing vendor files are not served. Test: `tests/server/test_vendor.py`.
- A newer database is refused at start. Test: `tests/server/test_process.py::test_newer_database_is_refused_at_start`.
- The kiosk stops cleanly on SIGTERM and SIGINT. Test: `tests/kiosk/test_kiosk.py` (Linux only).
- The installer refuses dangerous install folders, including the source checkout and symlinks to it. Test: `test_install_refuses_the_source_checkout_and_folders_around_it` (Linux only).
- Uninstall removes files only from a folder with the marker, and removes only the boot word it added. Tests: `test_uninstall_refuses_a_folder_without_the_marker`, `test_uninstall_removes_only_the_word_we_added` (Linux only).
- Program files are never chowned to the service user. Test: `test_program_files_are_readable_by_everyone` (Linux only).
- A Wayland or X11 socket is detected, and a missing display is an error. Tests: `test_wayland_socket_is_detected_and_used`, `test_x11_socket_is_detected_and_used`, `test_no_display_socket_is_an_error_that_systemd_can_retry` (Linux only).
- The WAL switch retries "disk I/O error" as well as lock errors. Test: `tests/server/test_store.py::test_wal_switch_retries_disk_io_errors`.

## What was not measured

No frame rate, memory use, CPU load, boot time or behaviour on Raspberry Pi hardware has been measured. The kiosk parts are tested on Linux with a stand-in browser, not with real Chromium on a Pi. Windows has not been tested for the kiosk. Symlink refusal and Wayland socket detection need Linux; they were not run on Windows. The Ctrl+C path on Windows is not automated; Ctrl+Break is.

## Adding an effect

1. Create `app/effects/<name>.js` with a default export that has `name`, `label`, `fragment` (for example `<name>.frag.glsl`), `controls` and a `uniforms` function. Copy one of the existing modules as a start.
2. Add the fragment shader as `app/shaders/<name>.frag.glsl`.
3. Add `'./<name>.js'` to `EFFECT_MODULES` in `app/effects/registry.js`.
4. Add the name to `EFFECTS` in `server/schema.py`, so that the server accepts it for `currentEffect`.
5. Run `npm test` and `python -m pytest -q tests/server`.

## Tests

    python -m venv .venv-server
    .venv-server/Scripts/python -m pip install pytest        (Windows; use bin/python on Linux)
    .venv-server/Scripts/python -m pytest -q tests/server
    npm test
    python -m pytest -q tests/browser                        (needs requirements-dev.txt and Playwright Chromium)
    python -m pytest -q tests/kiosk                          (Linux only)

CI runs these on Linux and Windows (the kiosk tests on Linux only), with Python 3.11 and 3.14 for the server.

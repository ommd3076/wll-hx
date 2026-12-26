# wxll.hx: locked plan

Approved on 2026-12-26. A full-screen camera instrument: camera, optional face tracking, WebGL print effects (stipple, risograph, cyanotype). Plain JavaScript modules, no framework, no build step, no runtime CDN. A small Python standard-library server on 127.0.0.1 serves the app and stores settings. Branch: `master`.

Label used everywhere: "Linux kiosk-ready (not hardware-tested on Raspberry Pi)". No claim about frame rate, memory or boot time. No em dashes, no emoji.

## Files and owners

| Path | Owner |
|---|---|
| `server/` (`__main__.py`, `app.py`, `store.py`, `schema.py`, `vendor.py`, `faults.py`, `migrations/0001_initial.sql`) | server agent |
| `vendor/manifest.json`, `vendor/files/` (ignored by git), `scripts/fetch_vendor.py` | server agent |
| `kiosk/start.sh`, `kiosk/install.sh`, `kiosk/wxll-hx.service`, `tests/server/`, `tests/kiosk/`, `.github/workflows/ci.yml`, `README.md` | server agent |
| `app/` (page, modules, shaders, CSS), `package.json` (test script only), `tests/unit/` (node --test), `tests/browser/` (Python Playwright), `requirements-dev.txt` | page agent |

Removed: root `index.html`, `app/settings-page.html`, root `start.sh`, `start.bat`, `install.sh`, `wxll-hx.service`, `config.json`, `SPEC.md`, `ARCHITECTURE.md`, `VERIFY.md`, `app/effects/shaderLoader.js`. Windows development uses `python -m server`.

## Settings schema (one source: `server/schema.py`, sent to the page)

| Key | Type and range | Default |
|---|---|---|
| `cameraDeviceId` | null or string up to 256 | null |
| `mirror` | bool | true |
| `showHud` | bool | false |
| `showMesh` | bool | false |
| `faceTracking` | bool | true |
| `faceDetail` | 0..1 | 0.5 |
| `audioReactive` | bool | false |
| `audioReactivity` | 0..1 | 0.5 |
| `currentEffect` | stipple, risograph, cyanotype | stipple |
| `dotSize` | 2..24 | 4 |
| `density` | 0.1..1.5 | 0.85 |
| `inkColor`, `paperColor` | three numbers 0..1 | black, white |
| `ink1Color`, `ink2Color` | three numbers 0..1 | 0.95 0.2 0.4 and 0.1 0.1 0.4 |
| `angleOffset` | -90..90 | 0 |
| `exposure` | 0.2..3 | 1.2 |
| `contrast` | 0..2 | 0.6 |
| `vignetteStrength`, `grainAmount` | 0..1 | 0.3, 0.5 |
| `toneColor` | three numbers 0..1 | 0.2 0.4 0.7 |

Unknown keys, wrong types, booleans as numbers, NaN and infinity are refused.

## HTTP interface (JSON, 127.0.0.1 only, default port 8137)

- `GET /healthz`: `{"status":"ok","schema":1}` after a real database read.
- `GET /api/state`: `{"revision":n,"settings":{...},"schema":[{"key","type","min","max","step","default","options"}],"presets":[{"name","revision","updated_at"}],"vendor":{"status":"ok"|"missing"|"tampered","files":[names with a problem]}}`.
- `PUT /api/settings` with `{"revision":n,"settings":{all keys}}`: 200 `{"revision":n+1,"settings":{...}}`; 409 `{"error","revision","settings"}` with the current state when the revision is old.
- `PUT /api/presets/<name>` with `{"revision":r|0,"settings":{all keys}}`: 0 creates, otherwise the current preset revision; 200 or 409. Names: 1 to 40 letters, digits, space, dash, underscore, trimmed.
- `GET /api/presets/<name>`; `POST /api/presets/<name>/apply` with `{"revision":settings revision}`: replaces the settings in one transaction; `DELETE /api/presets/<name>?revision=r`.
- At most 50 presets. Errors: `{"error": text}` with 400, 403, 404, 405, 409, 413, 415, 503.
- Static: `/` is `app/index.html`; `/app/...`; `/vendor/...` only files in the manifest whose SHA-256 is right (checked when first served and again when size or mtime changes; otherwise 503). No directory listing, no path outside the folders, correct MIME types (`text/javascript`, `application/wasm`).
- Every answer: CSP `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(self), microphone=(self), geolocation=()`, `Cache-Control: no-store` for the API.
- Host must be 127.0.0.1 or localhost with the port. Writes need `Content-Type: application/json` and an `Origin` that is absent or the same origin. Body at most 16 KB. Socket timeouts.

## Store

SQLite, standard library: WAL, synchronous FULL, foreign_keys ON, busy_timeout 5000, BEGIN IMMEDIATE. WAL switch retried while locked; the schema version is read again under the write lock, so several processes can open a new database together. Compare-and-swap on the revision inside the write transaction. A database that is newer than the code is refused. State folder: `WXLL_STATE_DIR`, default `~/.local/state/wxll-hx` (Windows: `%LOCALAPPDATA%\wxll-hx`).

## Vendor files

`vendor/manifest.json`: exact version, URL, size and SHA-256 of each file of `@mediapipe/tasks-vision` (`vision_bundle.mjs`, the wasm loader and wasm files it needs) and the versioned FaceLandmarker model (no `latest` URL). Served as `/vendor/tasks-vision/vision_bundle.mjs`, `/vendor/tasks-vision/wasm/` and `/vendor/models/face_landmarker.task`. `scripts/fetch_vendor.py`: HTTPS only, size limit, hash check on the temporary file, fsync, atomic rename, safe to repeat, `--check` for verification only. Nothing is fetched at runtime.

## Page

- Boots with settings from `/api/state`. If the server cannot be reached for a save, the page says "Not saved" and tries again; on 409 it takes the newer state and says so. No localStorage.
- Camera: endless retries, delay doubling from 1 s to at most 30 s, reset after success; also after a permission refusal (slow retries plus a button). Honours `cameraDeviceId` with a fallback to any camera when it is gone. Reacts to `devicechange` and track `ended` and `mute`.
- Audio: a separate microphone request, only when `audioReactive` is on; any failure shows "Audio off" and changes nothing else. Turning it off stops the track.
- Face tracking: only when the vendor files are valid. Otherwise "Face tracking off" and all effects work. No float textures. Uniforms `u_faceCenter`, `u_faceRadius`, `u_faceConfidence`, smoothed, 0 confidence without a face. `faceDetail` makes the grain finer around the face in all three effects, visibly and measurably.
- WebGL: context loss prevented from being final, then full rebuild of shaders, buffers and textures. A shader or program error is shown as text, never a silent black screen. No GL error per frame.
- One source per shader: the `.glsl` files, loaded with `fetch`; a failed load is an error, not a passthrough.
- Rendering stops while the tab is hidden and resumes.
- Settings panel: editorial style (paper tone, serif headings, thin rules, one accent), a dialog with real labels, keyboard and touch, focus kept and returned, `prefers-reduced-motion`, usable at 375 px and 1920 px, touch targets of at least 44 px. Presets: save, apply, delete with an inline confirmation. Keys: Escape panel, H readout, M mesh, arrow left and right effect. Keys do nothing while a field has focus. Tab keeps its normal meaning.
- No inline script or style, no `innerHTML` with data.

## Kiosk

- `start.sh`: starts the server, polls `/healthz` with a limit, opens Chromium at `http://127.0.0.1:<port>/` with a dedicated profile in the state folder, never `file://`. SIGTERM and SIGINT stop both; if either dies, both stop with an error so that systemd restarts. Camera permission through a managed Chromium policy for exactly this origin, not `--use-fake-ui-for-media-stream`. X11 and Wayland are detected, not forced.
- Unit: runs as an ordinary user, `ProtectSystem=strict`, `ReadWritePaths` only the state folder, `NoNewPrivileges`, no memory limit, sensible restart limits, logs to the journal.
- `install.sh`: `set -euo pipefail`, stops at the first error, `--dry-run` changes nothing, safe to run twice, `/boot/firmware` and `/boot` handled, never edits a boot file twice and keeps a backup, `--uninstall`.

## Proof

- Server: 8 real writers with one revision (one wins), first-open race, kills at named points and at random during writes (an acknowledged save is always there, the state is always complete), tampered and missing vendor files, route table with hostile input.
- Page: node tests for pure logic; headless Chromium with its fake camera reads real pixels of each effect, before and after context loss, camera loss and return, the measurable effect of `faceDetail`, zero requests to other hosts, no console errors.
- Kiosk: `bash -n`, shellcheck, `systemd-analyze verify`, dry run twice, and a real start and stop of `start.sh` with a stand-in browser on the Linux CI runner.
- CI: Linux for everything, Windows for server, node and browser tests. Python 3.11 and 3.14.

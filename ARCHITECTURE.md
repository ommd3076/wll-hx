# wxll.hx — Architecture

## Design Tenets

1. **Offline-first.** Zero CDN fetches after first setup. Everything — models, WASM, fonts — served from local filesystem.
2. **WebGL effects, not Canvas2D.** No per-pixel JS loops in the hot path. All looks are fragment shaders.
3. **Pluggable effects.** One file per effect, no core edits. Registry pattern.
4. **Degrade, don't crash.** No face? Render raw video. Camera dies? Retry loop. Audio absent? Silence.
5. **Pi-first.** Target VideoCore VI GPU. WebGL1 with minimal extensions. No WebGPU.

---

## Module Tree

```
wxll-hx/
├── app/
│   ├── index.html           # Entry shell: one <div>, inline CSS, script module
│   ├── app.js               # Orchestrator: frame loop, module wiring, lifecycle
│   ├── config.js            # Settings read/write, defaults, LocalStorage/JSON fs
│   ├── capture/
│   │   └── camera.js        # getUserMedia lifecycle + reconnect loop
│   ├── tracking/
│   │   ├── factory.js       # MediaPipe FaceLandmarker wrapper
│   │   └── overlay.js       # Face mesh canvas overlay (optional)
│   ├── effects/
│   │   ├── registry.js      # Effect registry: register(name, descriptor)
│   │   ├── pipeline.js      # WebGL pipeline: FBO management, luminance pass, draw
│   │   ├── stipple.js       # Stippling effect module
│   │   ├── risograph.js     # Duotone halftone effect module
│   │   └── cyanotype.js     # Cyanotype tonemap effect module
│   ├── shaders/
│   │   ├── quad.vert.glsl   # Fullscreen quad (all passes use this)
│   │   ├── luma.frag.glsl   # Luminance extraction (Pass 1)
│   │   ├── stipple.frag.glsl
│   │   ├── risograph.frag.glsl
│   │   └── cyanotype.frag.glsl
│   ├── audio/
│   │   └── analyzer.js      # Web Audio AnalyserNode → uniform-friendly values
│   └── ui/
│       ├── hud.js            # FPS, effect name, status overlay
│       └── settings.js       # Slide-out control panel
├── models/                   # Self-hosted MediaPipe artifacts
│   ├── face_landmarker.task  # FaceLandmarker model (float16)
│   └── vision_wasm_internal.js  # MediaPipe WASM loader
├── config.json               # Shipped defaults / user-editable
├── install.sh                # Pi kiosk setup script
├── wxll-hx.service           # systemd unit
├── SPEC.md
├── ARCHITECTURE.md
├── VERIFY.md
└── README.md
```

## Data Flow (Per Frame)

```
   ┌──────────┐
   │  Camera  │  getUserMedia → <video> element
   └────┬─────┘
        │
   ┌────▼──────┐
   │  Frame    │  requestAnimationFrame tick
   │  Tick     │
   └────┬──────┘
        │
   ┌────▼──────────────┐
   │  FaceLandmarker   │  .detectForVideo(video, timestamp)
   │  (async)          │  → { landmarks: [[x,y,z],...], faceBlendshapes }
   └────┬──────────────┘
        │
   ┌────▼──────────────────┐
   │  Pipeline.process()    │
   │  1. Upload video → GL texture (texImage2D)
   │  2. Pass 1: luma.frag → luminance FBO
   │  3. Bind effect frag shader
   │  4. Set uniforms:
   │     - u_video (tex unit 0)
   │     - u_luminance (tex unit 1)
   │     - u_resolution (vec2)
   │     - u_time (float, seconds)
   │     - u_landmarks (sampler2D — 468 landmarks baked into tex)
   │     - u_landmarkCount (int)
   │     - u_audio (float[16] — frequency bands, or uniform array)
   │     - u_params (effect-specific struct/float4)
   │  5. Draw fullscreen quad → output canvas
   └────┬──────────────────┘
        │
   ┌────▼──────┐
   │  Screen   │  Composited to <canvas>
   └───────────┘
```

Audio path (separate from frame loop, runs independently):
```
   AudioContext.createMediaStreamSource(stream)
     → AnalyserNode (fftSize=256)
       → getByteFrequencyData()
         → smoothed via EMA → u_audio float[16] uniforms
```

## Module Interfaces

### camera.js
```js
export async function createCamera(videoElement, constraints?)
  → { start, stop, onDisconnect, onReconnect }

// Internal: retry loop with exponential backoff
// Events: 'connect', 'disconnect', 'error'
```

### tracking/factory.js
```js
export async function createTracker(videoElement)
  → { detect(video, timestamp) → FaceLandmarkerResult | null, close() }

// Internally loads MediaPipe from local models/ path
// Returns null landmarks on failure (never throws)
```

### effects/registry.js
```js
export const registry = {
  effects: new Map(),
  register(module) { ... },
  get(name) { ... },
  list() { ... },
  current: null,
}
```

### effects/pipeline.js
```js
export function createPipeline(canvas)
  → { process(videoFrame, landmarks, effectName, params, audio),
      setEffect(name),
      resize(w, h),
      dispose() }
```

### Effect Module Contract
```js
export const name = 'stipple';        // unique key
export const label = 'Stippling';     // display name
export const defaults = {             // uniform defaults
  dotSize: { value: 2.0, min: 0.5, max: 8.0, step: 0.1 },
  density: { value: 0.5, min: 0.0, max: 1.0, step: 0.05 },
};
// Fragment shader source (loaded or inlined)
export const fragSrc = ``;
```

### config.js
```js
export function loadConfig() → Config
export function saveConfig(config)
export function resetConfig()
// Persisted to localStorage in browser, or JSON file via fetch+PUT in kiosk
```

---

## WebGL Pipeline Design

### Why Two-Pass

Pi 4's VideoCore VI has limited shader complexity and texture bandwidth.
Extracting luminance once per frame (a cheap pass) and feeding it as a
texture to each effect shader avoids recomputing `dot(rgb, vec3(0.299, 0.587, 0.114))`
per pixel per effect. It also means effects can sample the luminance
texture arbitrarily (e.g. stippling needs scattered lookups, not just
per-pixel).

### Pass Details

**Pass 0 — Video Upload:**
```
texImage2D(TEXTURE_2D, 0, RGB, RGB, UNSIGNED_BYTE, video)
```
Uses `OES_texture_npot` (Pi GLES supports it) — video is 1280×720, NPOT.

**Pass 1 — Luminance:**
```
FBO A (1280×720, LUMINANCE texture)
   Shader: luma.frag
   Output: R channel = luminance
```

**Pass 2 — Effect:**
```
FBO B or screen (1280×720)
   Shader: effect.frag (binds video tex + luma tex)
   Output: RGBA screen
```

### Landmarks → GPU

FaceLandmarker returns 468 3D points. Uploaded as a 468×1 RGBA texture
(4 floats per pixel: x, y, z, confidence) at the start of each frame.
The fragment shader samples this texture at the pixel corresponding to
the landmark index it needs. This avoids 468 JS→GL uniform uploads.

### GL State Notes

- `gl.UNPACK_FLIP_Y_WEBGL = true` — video is top-left origin
- `gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)` — RGB textures
- All textures use `gl.LINEAR` min/mag filter, `gl.CLAMP_TO_EDGE` wrap
- One VAO with static quad → re-bind each frame
- `gl.enable(gl.BLEND)` only for mesh overlay; effects are opaque

### Fallback Chain

1. WebGL2 with `EXT_color_buffer_float` → full precision
2. WebGL1 with `OES_texture_float` → float FBOs
3. WebGL1 with `RGB` → byte LUT (luma pass outputs to LUMINANCE8)
4. Canvas2D fallback → downsampled grid (emergency only, not in hot path)

---

## Effect Algorithms

All three effects implement a stylized monochrome/duotone look.
They share the luminance pre-pass and differ only in the spatial transform.

### Stippling
- Input: Luminance texture (1 channel)
- Output: Black dots on white background (or ink/paper colors)
- Algorithm: For each output pixel, sample luminance at a jittered offset.
  If luminance > threshold at that offset, output paper color; else ink color.
  Dot size controlled by mipmap level / sampling radius.
- Shader complexity: ~20 ALU, 4 texture samples

### Risograph (Duotone Halftone)
- Input: Luminance texture
- Output: Two ink colors (e.g. fluorescent pink + navy) with halftone screen
- Algorithm: Two overlapping halftone screens at different angles (e.g. 45° and 75°),
  each mapping luminance to dot size for one ink layer.
  Paper color shows through where both inks are absent.
- Shader complexity: ~30 ALU, 6 texture samples

### Cyanotype
- Input: Video RGB texture + luminance
- Output: Prussian blue toned print
- Algorithm: Classic cyanotype curve — map luminance through a custom
  tone curve (S-curve with dark compression), then tint in blue-brown range.
  Add optional grain texture and border vignette.
- Shader complexity: ~25 ALU, 2 texture samples

---

## Audio Reactivity

```js
// Singleton AudioContext (created on first user gesture)
const ctx = new AudioContext();
const src = ctx.createMediaStreamSource(cameraStream);
const analyser = ctx.createAnalyser();
analyser.fftSize = 256;
analyser.smoothingTimeConstant = 0.8;
src.connect(analyser);
// analyser not connected to destination (no speaker output)

// Each frame:
const data = new Uint8Array(analyser.frequencyBinCount);
analyser.getByteFrequencyData(data);
// Downsample 128 bins → 16 uniform values
// EMA smooth: u_audio[i] = 0.7 * u_audio[i] + 0.3 * (data[band] / 255)
```

The 16-band vector is uploaded as `uniform float u_audio[16]`.
Effects use whichever bands they like — e.g. stippling maps low-bass energy
to dot size, risograph maps mid-range to screen rotation angle.

---

## Camera Reconnect Loop

```
start():
  try getUserMedia(preferredConstraints)
  if success → wire stream to video element, emit 'connect'
  if NotAllowedError → display permission prompt, retry on user action
  if NotFoundError → try fallback device list, if none → emit 'error'
  if any error → schedule retry in 1s

on stream 'ended' event:
  schedule retry in 1s
  set state = 'disconnected'
  effects render placeholder (static noise or last frame)

retry loop (internal):
  backoff = min(1000 * 2^attempt, 10000) ms
  attempt++
  try getUserMedia again
  if success:
    attempt = 0
    set state = 'connected'
    emit 'reconnect'
  else if attempt < 10:
    schedule retry with backoff
  else:
    emit 'camera_failed' (persistent error, user must reload)

stop():
  stream.getTracks().forEach(t => t.stop())
  cancel any scheduled retry
```

---

## Kiosk Boot Sequence

1. **systemd** starts `wxll-hx.service` at `multi-user.target`
2. Service launches `start.sh` as the `pi` user
3. `start.sh`:
   - Waits for display: `xrandr` or `vcgencmd` display detection
   - Launches `chromium-browser --kiosk --autoplay-policy=no-user-gesture-required --disable-restore-session-state --disable-session-crashed-bubble --no-first-run --ozone-platform=wayland file:///opt/wxll-hx/app/index.html`
   - Hides cursor with `unclutter -idle 0.01 -root` or `SSP_ENABLE_CURSOR=0`
4. `chromium-browser` loads the page, which:
   - Loads all JS modules (local, no network)
   - Initializes camera → tracking → pipeline
   - Starts frame loop
5. If browser crashes: systemd `Restart=always` re-launches `start.sh`
6. If page JS crashes: page auto-reloads via `window.onerror` handler that calls `location.reload()`

---

## File Naming Convention

- JS modules: `kebab-case.js` — one default export, named exports where appropriate
- GLSL files: `kebab-case.{vert,frag}.glsl`
- Config/data: camelCase keys, `.json` extension
- All source in `app/`, organized by concern

## Versioning

SemVer. Version in `package.json` (if we add one) or `config.json`.
Tags in git: `v0.1.0`, etc.

# wxll.hx — Production Spec

## Target Hardware

| Component | Minimum | Preferred | Notes |
|-----------|---------|-----------|-------|
| Board | Raspberry Pi 4 (4GB) | Raspberry Pi 5 (8GB) | Pi 4 is the floor; Pi 5 gives headroom for audio + 720p |
| Camera | Pi Camera Module v2 (8MP) | Pi Camera Module v3 (12MP) | USB UVC webcam fallback (Logitech C920-class) |
| Display | HDMI 1080p @ 60Hz | HDMI 1080p @ 60Hz | Renders at 720p internal, upscaled by GPU |
| Storage | 16GB microSD | 32GB microSD | OS + local MediaPipe models + browser cache |
| Network | Offline after first boot | Offline after first boot | No CDN fetches in hot path; models self-hosted |
| Power | 5V/3A USB-C | 5V/5A (Pi 5 PD) | Expect dirty disconnect/power-loss survival |

## Performance Budget

| Metric | Target | Measurement Method |
|--------|--------|-------------------|
| Resolution | 720p (1280×720) internal | `requestVideoFrameCallback` width/height |
| Frame rate | 30 fps sustained | `performance.now()` delta over 60-frame rolling window |
| CPU usage | <70% (any core) | `top -b -n 1` during 30-min run |
| Memory | <400MB RSS | `ps -o rss= -C chromium-browser` |
| GPU memory | <128MB | `vcgencmd get_mem gpu` |
| First frame latency | <5s from power-on | Stopwatch from HDMI sync to first rendered frame |
| Shader compile | <500ms total | `performance.mark` before/after `gl.compileShader` |

## Failure Modes & Design Responses

| Failure | Behavior | Recovery |
|---------|----------|----------|
| Camera disconnect | `getUserMedia` fails → retry loop | 1s backoff, max 30s, resume on reconnect |
| No face in frame | Tracking returns no landmarks | Effect renders raw video; mesh overlay hides |
| Low light (lux <10) | Tracking degrades gracefully | Effect auto-boosts contrast in tone-map |
| Network offline at boot | Local files served from filesystem | All MediaPipe WASM + models bundled in `models/` |
| Browser crash | systemd `Restart=always` | Sub-second restart; settings file persists state |
| Power loss mid-session | Config saved to disk on each setting change | No recovery needed; next boot loads last config |
| GPU out of memory | `gl.getError` returns `OUT_OF_MEMORY` | Fall back to Canvas2D with 2× downsampled grid |
| Audio device absent | `AnalyserNode` returns silence | Uniforms read 0; effects render without audio reactivity |

## Build & Deploy Pipeline

| Artifact | Location | Format |
|----------|----------|--------|
| Source | `app/` | ES modules (unsplit, served via `python3 -m http.server` or nginx) |
| Shaders | `shaders/` | Separate `.glsl` files, loaded at init as text |
| Models | `models/` | MediaPipe FaceLandmarker WASM + `.tflite`, pre-downloaded |
| Config | `config.json` | JSON persisted to `localStorage` (browser) or file (kiosk) |
| Service | `/etc/systemd/system/wxll-hx.service` | systemd unit |
| Launch | `/opt/wxll-hx/start.sh` | Shell script for `--kiosk` mode |

## Acceptance Criteria (Pass/Fail Gate)

1. **720p @ 30fps** on Pi 4/5, sustained over 30 min — PASS/FAIL
2. **Memory flat-line** over same run (<5% growth) — PASS/FAIL
3. **Camera hot-plug**: unplug → retry → resume, three consecutive reps — PASS/FAIL
4. **Cold boot → first frame** <5s with network disabled — PASS/FAIL
5. **Offline full operation** after first boot — PASS/FAIL
6. **Browser crash auto-restart** via systemd — PASS/FAIL
7. **No face = safe degrade** (raw video renders, no crash) — PASS/FAIL
8. **New effect = one file drop-in** (no switch statement edits) — PASS/FAIL

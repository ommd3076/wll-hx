# wxll.hx

**Live visual instrument.** Camera-driven, face-tracked visual synthesizer rendering risograph, cyanotype, and stippling looks in real time. Boots straight into full-screen kiosk on Raspberry Pi. Designed for galleries, installations, and live performance.

```
          ╭─────────────────────────╮
          │      wxll.hx            │
          │  camera → face track    │
          │  → WebGL effects → HDMI │
          ╰─────────────────────────╯
```

## Quick Start (Pi)

```bash
# On a fresh Raspberry Pi OS (bookworm or later)
sudo apt update && sudo apt install -y git
git clone https://github.com/your-org/wxll-hx.git
cd wxll-hx
sudo bash install.sh
sudo reboot
```

The Pi boots directly into the visual instrument. No monitor, mouse, or keyboard needed after setup.

## Hardware Requirements

| Component | Minimum | Recommended |
|-----------|---------|-------------|
| Board | Raspberry Pi 4 (4GB) | Raspberry Pi 5 (8GB) |
| Camera | Pi Camera Module v2 | Pi Camera Module v3 (autofocus) |
| Storage | 16GB microSD (A2 class) | 32GB microSD |
| Power | 5V/3A USB-C | 5V/5A official Pi 5 PSU |
| SD card speed | A2 / V30 | A2 / V30 |
| Display | Any HDMI (1080p) | Any HDMI (1080p) |

USB UVC webcams (Logitech C920-class) work as fallback.

## Architecture

```
wxll-hx/
├── app/
│   ├── index.html          # Entry point (loaded by browser)
│   ├── app.js              # Orchestrator — wires everything together
│   ├── config.js           # Settings persistence (localStorage)
│   ├── capture/
│   │   └── camera.js       # Camera lifecycle + auto-reconnect
│   ├── tracking/
│   │   ├── factory.js      # MediaPipe FaceLandmarker wrapper
│   │   └── overlay.js      # Face mesh canvas draw
│   ├── effects/
│   │   ├── registry.js     # Pluggable effect registry
│   │   ├── pipeline.js     # WebGL two-pass shader pipeline
│   │   ├── shaderLoader.js # .glsl file fetcher + cache
│   │   ├── stipple.js      # Stippling effect
│   │   ├── risograph.js    # Duotone halftone effect
│   │   └── cyanotype.js    # Cyanotype effect
│   ├── shaders/
│   │   ├── quad.vert.glsl
│   │   ├── luma.frag.glsl
│   │   ├── stipple.frag.glsl
│   │   ├── risograph.frag.glsl
│   │   └── cyanotype.frag.glsl
│   ├── audio/
│   │   └── analyzer.js     # Web Audio frequency analyzer
│   └── ui/
│       ├── hud.js          # FPS, effect name, camera state
│       └── settings.js     # Slide-out settings panel
├── models/                  # Self-hosted MediaPipe WASM + model
├── config.json              # Shipped default settings
├── start.sh                 # Kiosk launch script
├── wxll-hx.service          # systemd unit
├── install.sh               # Setup script
├── SPEC.md                  # Hardware targets & acceptance criteria
├── ARCHITECTURE.md          # Detailed architecture doc
├── VERIFY.md                # Verification tests
└── README.md                # This file
```

## Adding a New Effect

Effects are one-file plug-ins. No core code changes needed.

1. Copy an existing effect:
   ```bash
   cp app/effects/stipple.js app/effects/myEffect.js
   ```

2. Edit `app/effects/myEffect.js`:
   - Change `name` (unique key, lowercase)
   - Change `label` (display name)
   - Write your fragment shader as `fragSrc` string

3. Register it in `app/app.js`:
   ```js
   import * as myEffect from './effects/myEffect.js';
   // ... in init():
   this.registry.register(myEffect);
   ```

4. Reload. The effect appears in the settings panel and keyboard cycle.

### Shader Contract

Your fragment shader receives:
- `u_image` — video frame (tex unit 0)
- `u_luminance` — luminance of video (tex unit 1)
- `u_landmarks` — 468×1 RGBA texture of face landmarks (tex unit 2)
- `u_landmarkCount` — int, number of landmarks (0 if no face)
- `u_resolution` — vec2 output size
- `u_time` — float seconds since app start
- `u_mirror` — float 0.0 or 1.0
- `u_audio` — float[16] frequency bands (all 0 if absent)
- Effect-specific: `u_dotSize`, `u_density`, `u_inkColor`, etc.

All uniforms are optional — set `uniform float u_X;` only if you need it.
Use `v_texCoord` (varying) for UV coordinates.

## Settings & Controls

| Key | Action |
|-----|--------|
| `Esc` | Open/close settings panel |
| `h` | Toggle HUD |
| `m` | Toggle face mesh overlay |
| `Tab` | Cycle effects (when settings closed) |

Settings auto-save to `localStorage`. On kiosk Pi, they persist across
browser restarts.

## Camera Setup

### Pi Camera Module (CSI)

1. Ensure camera interface is enabled:
   ```bash
   sudo raspi-config nonint do_camera 0
   ```
2. Reboot. Camera should appear as `/dev/video0`.

### USB Webcam

Plug and play. The system falls back to the first `videoinput` device
if no CSI camera is found.

### Multiple Cameras

Set `cameraDeviceId` in config or specify the preferred device in the
settings panel.

## Audio Reactivity

wxll.hx optionally responds to audio from the camera's built-in microphone
(or any audio source routed to the browser). Enable "Audio Reactive" in
settings to map frequency bands to visual parameters:
- **Stippling**: low frequencies modulate dot size
- **Risograph**: mid frequencies modulate screen angle
- **Cyanotype**: overall energy modulates exposure

## Maintenance

### Updating

```bash
cd /opt/wxll-hx
sudo git pull
sudo systemctl restart wxll-hx
```

### Logs

```bash
journalctl -u wxll-hx -f                    # live service logs
tail -f /var/log/wxll-hx.log               # chromium output
```

### Remote Debugging

Connect from another machine on the same network:
1. Enable remote debugging on the Pi: edit `start.sh` and add
   `--remote-debugging-port=9222` to the chromium command
2. From your laptop: open `http://pi-ip:9222` in Chrome
3. You get full DevTools (timeline, console, elements)

### Recalibrating

Delete saved config:
```bash
rm /opt/wxll-hx/config.json
sudo systemctl restart wxll-hx
```

## Offline Boot

All dependencies are local:
- MediaPipe FaceLandmarker model (4.5MB) in `models/`
- MediaPipe WASM runtime (2MB) in `models/`
- Shader files in `shaders/`
- No CDN fetches, no internet required after first install

The first boot after `install.sh` downloads the model files.
After that, `rfkill block wifi` and it still works perfectly.

## Development

For laptop/local development:

```bash
cd wxll-hx
python3 -m http.server 8080
# Open http://localhost:8080/app/
```

Camera access requires HTTPS or localhost.

### Testing Effects Offline

```bash
# Replace the video source with a static image for shader development
# Set localStorage key to point to an image URL, or uncomment the
# fallback path in app.js
```

## Deployment Checklist

Before deploying to a gallery/installation:

- [ ] Run `VERIFY.md` A1–A8 on the actual Pi hardware
- [ ] Disable WiFi: `sudo rfkill block wifi`
- [ ] Test cold boot 3×
- [ ] Camera unplug/replug test
- [ ] 30-min endurance run (A1, A2)
- [ ] Set `showHud: false` in config for clean output
- [ ] Set `showMesh: false`
- [ ] Power-loss test: yank the cable, plug back in — it comes up on its own
- [ ] Create a release: `git tag v0.1.0 && git push --tags`

## License

MIT — see LICENSE file.

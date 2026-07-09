# wxll.hx — Verification

> Run these tests on target hardware (Pi 4/5) after every major change.
> Pass/fail per row. Record actual numbers next to Phase 1 targets.

## Acceptance Criteria

### A1: Sustained 720p @ 30fps

| Item | Target | Actual | Pass/Fail |
|------|--------|--------|-----------|
| Resolution | 1280×720 internal | | |
| Frame rate | ≥30 fps mean over 30 min | | |
| CPU usage | <70% any core | | |
| Memory RSS | <400MB | | |
| GPU memory | <128MB allocated | | |

**Method:**
1. Boot Pi into kiosk mode with camera pointing at a well-lit face
2. Let it run 30 minutes unattended
3. Collect metrics via SSH:
   ```
   # FPS log (from HUD — read from DOM or inject logging)
   chromium-browser --remote-debugging-port=9222 &
   # Memory
   ps -o rss= -C chromium-browser >> /tmp/mem.log  # every 60s
   # CPU
   top -b -n 180 -d 10 | grep chromium >> /tmp/cpu.log
   ```
4. Plot or compute mean + max

### A2: Memory Flat-Line

| Item | Target | Actual | Pass/Fail |
|------|--------|--------|-----------|
| Heap growth | <5% over 30 min | | |
| No monotonic climb | Flat or cycling | | |

**Method:**
- Same 30-min run as A1. Plot RSS vs time.
- Also check `chrome://tracing` or `chrome://memory-internals` for detached DOM trees.
- Suspect: WebGL textures not GC'd, event listeners attached per frame.

### A3: Camera Hot-Plug

| Item | Target | Actual | Pass/Fail |
|------|--------|--------|-----------|
| Unplug → retry starts | <1s to state=DISCONNECTED | | |
| Replug → resume | <10s to state=CONNECTED | | |
| 3 consecutive cycles | All pass | | |

**Method:**
1. Start wxll.hx, confirm camera working
2. Unplug camera (USB or CSI ribbon), observe HUD state
3. Wait 5s, replug camera, observe state
4. Repeat 3×

### A4: Cold Boot → First Frame

| Item | Target | Actual | Pass/Fail |
|------|--------|--------|-----------|
| Power-on to first frame | <5s | | |
| Network disabled | Must not block | | |

**Method:**
1. Disable WiFi: `sudo rfkill block wifi`
2. Power-cycle Pi (remove/re-insert USB-C)
3. Start stopwatch at HDMI sync (display lights up)
4. Stop when first rendered frame visible (not splash screen)
5. Run 3×, report min/mean/max

### A5: Offline Full Operation

| Item | Target | Actual | Pass/Fail |
|------|--------|--------|-----------|
| Boot with no network | All features work | | |
| No console 404s | Zero network fetches | | |

**Method:**
- Same as A4, but also check browser console (via `--remote-debugging-port`) for any `net::ERR_` or failed resource loads.

### A6: Browser Crash Auto-Restart

| Item | Target | Actual | Pass/Fail |
|------|--------|--------|-----------|
| Kill chromium → respawn | <3s | | |
| Service state after crash | active (running) | | |

**Method:**
1. `ssh` into Pi, `sudo systemctl status wxll-hx` — confirm active
2. `pkill chromium-browser` (or `kill -9 $(pgrep chromium)`)
3. Count seconds until display shows wxll.hx again
4. `sudo systemctl status wxll-hx` — should still show active (running)

### A7: No Face = Safe Degrade

| Item | Target | Actual | Pass/Fail |
|------|--------|--------|-----------|
| Face leaves frame | Effect renders raw video | | |
| Face re-enters | Tracking resumes | | |
| No console errors | Zero | | |

**Method:**
1. Stand in frame → tracker should show "FACE: yes" in HUD
2. Walk away from camera → "FACE: no" within 2s
3. Effect should still be rendering live video
4. Walk back → tracking resumes within 2s
5. Check console for errors

### A8: New Effect Drop-In

| Item | Target | Actual | Pass/Fail |
|------|--------|--------|-----------|
| Add new effect file | Works without core edits | | |
| Cycles in registry | Selectable and renders | | |

**Method:**
1. Copy `app/effects/stipple.js` → `app/effects/negative.js`
2. Rename `name` to `'negative'`, edit shader to invert colors
3. Import and register in `app.js` (one import + one register call)
4. Reload browser — new effect should appear in settings dropdown and render

---

## Performance Regression Test

Run this before every tagged release:

```bash
#!/bin/bash
# Quick smoke test for regressions
echo "== Frame rate (10s):"
# (inject via remote debugger or read HUD)
echo "== Memory:"
ps -o rss= -C chromium-browser
echo "== WebGL info:"
cat /proc/$(pgrep chromium)/smaps | grep -i gpu || echo "no GPU smaps"
echo "== Camera state:"
# Check video element readyState via remote debug protocol
echo "== Done"
```

## Notes

- All tests must pass on a **Pi 4 (4GB)** minimum. Pi 5 results are bonus.
- Log all test runs with exact Pi model, OS version, Chromium version.
- If a test fails, file a bug with the "Pass/Fail" row + actual number.
- The 30-min endurance test is the release gate. If A1 or A2 fails, don't tag.

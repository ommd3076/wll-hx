#!/bin/bash
# wxll.hx — kiosk boot script
# Launches chromium in fullscreen kiosk mode with camera access
# Designed for Raspberry Pi 4/5, Wayland or X11

set -e

APP_DIR="/opt/wxll-hx"
LOG_FILE="/var/log/wxll-hx.log"

echo "=== wxll.hx starting at $(date) ===" >> "$LOG_FILE"

# Wait for display subsystem
if [ -n "$DISPLAY" ]; then
    # X11: wait until xrandr reports connected displays
    for i in $(seq 1 30); do
        if xrandr --query 2>/dev/null | grep -q " connected"; then
            break
        fi
        sleep 0.5
    done
elif [ -n "$WAYLAND_DISPLAY" ]; then
    # Wayland: wait briefly
    sleep 2
fi

# Hide cursor (both methods for compatibility)
if command -v unclutter &> /dev/null; then
    unclutter -idle 0.01 -root &
elif command -v unclutter-xfixes &> /dev/null; then
    unclutter-xfixes &
fi

# Disable screen blanking / DPMS
if command -v xset &> /dev/null; then
    xset s off
    xset -dpms
    xset s noblank
fi

# Launch chromium in kiosk mode
exec chromium-browser \
    --kiosk \
    --no-first-run \
    --disable-restore-session-state \
    --disable-session-crashed-bubble \
    --disable-infobars \
    --disable-features=TranslateUI \
    --noerrdialogs \
    --autoplay-policy=no-user-gesture-required \
    --use-fake-ui-for-media-stream \
    --disable-pinch \
    --disable-touch-drag-drop \
    --overscroll-history-navigation=0 \
    --ozone-platform=wayland \
    "file://${APP_DIR}/app/index.html" \
    >> "$LOG_FILE" 2>&1

#!/usr/bin/env bash
# wxll.hx kiosk launcher.
#
# Starts the local server, waits until /healthz answers, then opens Chromium at
# http://127.0.0.1:<port>/ (never file://). SIGTERM or SIGINT stops both. If either
# process stops by itself, both are stopped and this script exits with an error,
# so systemd restarts the whole unit.
#
# Camera permission comes from a managed Chromium policy written by install.sh
# for exactly this origin. This script does not pass --use-fake-ui-for-media-stream.
#
# Display: WAYLAND_DISPLAY or DISPLAY from the environment is used when set. Otherwise
# the script waits up to WXLL_DISPLAY_WAIT seconds for a Wayland socket in
# XDG_RUNTIME_DIR or an X11 socket in /tmp/.X11-unix, and exits with an error if
# neither appears, so systemd tries again.

set -euo pipefail

ROOT="${WXLL_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
PORT="${WXLL_PORT:-8137}"
PYTHON="${WXLL_PYTHON:-python3}"
STATE_DIR="${WXLL_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/wxll-hx}"
POLL_LIMIT="${WXLL_POLL_LIMIT:-60}"
DISPLAY_WAIT="${WXLL_DISPLAY_WAIT:-60}"
X11_DIR="${WXLL_X11_SOCKET_DIR:-/tmp/.X11-unix}"

SERVER_PID=""
BROWSER_PID=""
SLEEP_PID=""
STOPPING=0

log() {
    printf '%s wxll-hx: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

die() {
    log "error: $*"
    exit 1
}

stop_all() {
    local pid
    if [ "$STOPPING" = 1 ]; then
        return 0
    fi
    STOPPING=1
    for pid in "$SLEEP_PID" "$BROWSER_PID" "$SERVER_PID"; do
        if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
            kill -TERM "$pid" 2>/dev/null || true
        fi
    done
    for pid in "$SLEEP_PID" "$BROWSER_PID" "$SERVER_PID"; do
        if [ -n "$pid" ]; then
            wait "$pid" 2>/dev/null || true
        fi
    done
}

on_signal() {
    log "stop requested"
    stop_all
    log "stopped"
    exit 0
}

trap on_signal TERM INT

case "$PORT" in
    ''|*[!0-9]*) die "WXLL_PORT must be a number from 1 to 65535" ;;
esac
if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
    die "WXLL_PORT must be a number from 1 to 65535"
fi

BROWSER_BIN=""
if [ -n "${WXLL_BROWSER:-}" ]; then
    command -v "$WXLL_BROWSER" >/dev/null 2>&1 || die "WXLL_BROWSER does not name a program: $WXLL_BROWSER"
    BROWSER_BIN="$WXLL_BROWSER"
else
    for candidate in chromium chromium-browser; do
        if command -v "$candidate" >/dev/null 2>&1; then
            BROWSER_BIN="$candidate"
            break
        fi
    done
fi
[ -n "$BROWSER_BIN" ] || die "no Chromium found; install chromium or set WXLL_BROWSER"

find_wayland() {
    local sock
    [ -n "${XDG_RUNTIME_DIR:-}" ] || return 1
    for sock in "$XDG_RUNTIME_DIR"/wayland-*; do
        if [ -S "$sock" ]; then
            WAYLAND_DISPLAY="${sock##*/}"
            export WAYLAND_DISPLAY
            return 0
        fi
    done
    return 1
}

find_x11() {
    local sock
    for sock in "$X11_DIR"/X*; do
        if [ -S "$sock" ]; then
            DISPLAY=":${sock##*/X}"
            export DISPLAY
            return 0
        fi
    done
    return 1
}

# Detect the display before anything starts, so a missing display is reported at once.
if [ -n "${WAYLAND_DISPLAY:-}" ]; then
    session=wayland
elif [ -n "${DISPLAY:-}" ]; then
    session=x11
else
    session=""
    deadline=$((SECONDS + DISPLAY_WAIT))
    while :; do
        if find_wayland; then
            session=wayland
            break
        fi
        if find_x11; then
            session=x11
            break
        fi
        if [ "$SECONDS" -ge "$deadline" ]; then
            die "no Wayland or X11 socket appeared within ${DISPLAY_WAIT} seconds"
        fi
        sleep 1
    done
fi
log "display: $session"

mkdir -p "$STATE_DIR/chromium-profile"
log "state folder: $STATE_DIR"

log "starting the server on port $PORT"
(cd "$ROOT" && exec "$PYTHON" -m server --port "$PORT" --state-dir "$STATE_DIR") &
SERVER_PID=$!

healthy=0
for _ in $(seq 1 "$POLL_LIMIT"); do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        die "the server stopped during start"
    fi
    if "$PYTHON" -c '
import sys, urllib.request
try:
    urllib.request.urlopen("http://127.0.0.1:%s/healthz" % sys.argv[1], timeout=2).read()
except Exception:
    sys.exit(1)
' "$PORT" 2>/dev/null; then
        healthy=1
        break
    fi
    sleep 0.5
done
if [ "$healthy" != 1 ]; then
    stop_all
    die "the server did not answer /healthz"
fi
log "server is healthy"

flags=(
    --kiosk
    --user-data-dir="$STATE_DIR/chromium-profile"
    --no-first-run
    --disable-session-crashed-bubble
    --disable-restore-session-state
    --disable-infobars
    --noerrdialogs
    --autoplay-policy=no-user-gesture-required
    --overscroll-history-navigation=0
)
if [ "$session" = wayland ]; then
    flags+=(--ozone-platform=wayland)
else
    flags+=(--ozone-platform=x11)
fi

URL="http://127.0.0.1:${PORT}/"
log "opening $URL with $BROWSER_BIN"
"$BROWSER_BIN" "${flags[@]}" "$URL" &
BROWSER_PID=$!

while :; do
    sleep 1 &
    SLEEP_PID=$!
    wait "$SLEEP_PID" 2>/dev/null || true
    SLEEP_PID=""
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        log "the server stopped"
        stop_all
        exit 1
    fi
    if ! kill -0 "$BROWSER_PID" 2>/dev/null; then
        log "Chromium stopped"
        stop_all
        exit 1
    fi
done

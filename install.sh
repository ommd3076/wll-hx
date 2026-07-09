#!/bin/bash
# wxll.hx — Raspberry Pi kiosk installer
# Run: curl -sL https://your-server/install.sh | sudo bash
# Or: sudo bash install.sh

set -euo pipefail

echo "==> wxll.hx — Pi kiosk installer"

# --- Check platform ---
if [ ! -f /proc/device-tree/model ] || ! grep -qi "Raspberry Pi" /proc/device-tree/model 2>/dev/null; then
    echo "[WARN] Not running on a Raspberry Pi. Install may need adjustments."
fi

# --- Dependencies ---
echo "[1/5] Installing system dependencies..."
apt-get update -qq
apt-get install -y -qq \
    chromium-browser \
    unclutter \
    x11-utils \
    xdotool \
    git \
    || { echo "apt install failed — check internet connection"; exit 1; }

# --- Install directory ---
echo "[2/5] Installing wxll-hx to /opt/wxll-hx..."
INSTALL_DIR="/opt/wxll-hx"
mkdir -p "$INSTALL_DIR"

# If running from the repo directory, copy files
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$SCRIPT_DIR/app/index.html" ]; then
    cp -r "$SCRIPT_DIR/app" "$SCRIPT_DIR/models" "$SCRIPT_DIR/config.json" "$INSTALL_DIR/" 2>/dev/null || true
    cp "$SCRIPT_DIR/start.sh" "$INSTALL_DIR/"
else
    # Clone from git
    if [ -z "${REPO_URL:-}" ]; then
        echo "[ERROR] No source files found and no REPO_URL set."
        echo "  Clone the repo first or set REPO_URL env var."
        exit 1
    fi
    git clone "$REPO_URL" /tmp/wxll-hx-repo
    cp -r /tmp/wxll-hx-repo/app /tmp/wxll-hx-repo/models "$INSTALL_DIR/"
    cp /tmp/wxll-hx-repo/start.sh "$INSTALL_DIR/"
    rm -rf /tmp/wxll-hx-repo
fi

chmod +x "$INSTALL_DIR/start.sh"
chown -R pi:pi "$INSTALL_DIR"

# --- Download MediaPipe models ---
echo "[3/5] Downloading MediaPipe models (offline boot support)..."
MODELS_DIR="$INSTALL_DIR/models"
mkdir -p "$MODELS_DIR"

# FaceLandmarker model (float16, ~4.5MB)
if [ ! -f "$MODELS_DIR/face_landmarker.task" ]; then
    echo "  Downloading face_landmarker.task..."
    curl -sL -o "$MODELS_DIR/face_landmarker.task" \
        "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task"
fi

# MediaPipe WASM files — use tasks-vision bundle
if [ ! -f "$MODELS_DIR/vision_wasm_internal.js" ]; then
    echo "  Downloading MediaPipe WASM bundle..."
    # The @mediapipe/tasks-vision NPM package contains the WASM + JS loader
    # We download the CDN version and cache it locally
    BASE="https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm"
    for f in vision_wasm_internal.js vision_wasm_internal.wasm; do
        echo "  Downloading $f..."
        curl -sL -o "$MODELS_DIR/$f" "$BASE/$f"
    done
fi

chown -R pi:pi "$MODELS_DIR"

# --- Install systemd service ---
echo "[4/5] Installing systemd service..."
cp "$SCRIPT_DIR/wxll-hx.service" /etc/systemd/system/wxll-hx.service
systemctl daemon-reload
systemctl enable wxll-hx.service

# --- Configure Raspberry Pi optimizations ---
echo "[5/5] Applying Pi optimizations..."

# GPU memory
if command -v raspi-config &> /dev/null; then
    # Set GPU memory to 128MB for smooth WebGL
    if grep -q "^gpu_mem=" /boot/config.txt 2>/dev/null; then
        sed -i 's/^gpu_mem=.*/gpu_mem=128/' /boot/config.txt
    else
        echo "gpu_mem=128" >> /boot/config.txt
    fi
fi

# Disable screen blanking
if ! grep -q "consoleblank=0" /boot/cmdline.txt 2>/dev/null; then
    sed -i 's/$/ consoleblank=0/' /boot/cmdline.txt
fi

# Enable camera interface
if command -v raspi-config &> /dev/null; then
    raspi-config nonint do_camera 0 2>/dev/null || true
fi

echo ""
echo "==> Install complete!"
echo ""
echo "  To start now:  sudo systemctl start wxll-hx"
echo "  To stop:       sudo systemctl stop wxll-hx"
echo "  Status:        sudo systemctl status wxll-hx"
echo "  Logs:          journalctl -u wxll-hx -f"
echo "  Or:            tail -f /var/log/wxll-hx.log"
echo ""
echo "  Reboot to apply GPU/camera settings, or the service starts"
echo "  automatically on next boot."

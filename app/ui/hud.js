// HUD overlay — FPS, effect name, camera state, audio level
// Lightweight DOM-based, updated each frame when visible

export class HUD {
    constructor(container) {
        this.container = container;
        this.el = null;
        this.visible = true;
        this._fpsBuffer = [];
        this._fps = 0;
        this._lastTime = 0;
        this._frameCount = 0;
        this._fpsUpdateInterval = 500; // ms between FPS display updates

        this._build();
    }

    _build() {
        this.el = document.createElement('div');
        this.el.id = 'hud';
        this.el.style.cssText = `
            position: absolute;
            top: 8px;
            left: 8px;
            color: rgba(255, 255, 255, 0.8);
            font-family: 'SF Mono', 'Courier New', monospace;
            font-size: 12px;
            line-height: 1.6;
            text-shadow: 0 1px 3px rgba(0,0,0,0.8);
            pointer-events: none;
            user-select: none;
            z-index: 100;
        `;
        this.container.appendChild(this.el);
    }

    tick(timestamp) {
        if (!this.visible || !this.el) return;

        // Rolling FPS (60-frame window)
        this._frameCount++;
        if (this._lastTime > 0) {
            this._fpsBuffer.push(1000 / (timestamp - this._lastTime));
            if (this._fpsBuffer.length > 60) this._fpsBuffer.shift();
        }
        this._lastTime = timestamp;

        // Update DOM display at interval
        if (this._frameCount % Math.round(30 * (this._fpsUpdateInterval / 1000)) === 0) {
            const avgFps = this._fpsBuffer.length > 0
                ? Math.round(this._fpsBuffer.reduce((a, b) => a + b) / this._fpsBuffer.length)
                : 0;
            this._fps = avgFps;
        }
    }

    update(effectName, state, landmarksAvailable) {
        if (!this.visible || !this.el) return;

        const parts = [
            `FPS: ${this._fps}`,
            `FX: ${effectName || '—'}`,
            `CAM: ${state}`,
            `FACE: ${landmarksAvailable ? 'yes' : 'no'}`,
        ];

        this.el.textContent = parts.join('  |  ');
    }

    show() {
        this.visible = true;
        if (this.el) this.el.style.display = 'block';
    }

    hide() {
        this.visible = false;
        if (this.el) this.el.style.display = 'none';
    }

    destroy() {
        if (this.el && this.el.parentNode) {
            this.el.parentNode.removeChild(this.el);
        }
        this.el = null;
    }
}

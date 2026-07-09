// wxll.hx — main orchestrator
// Wires camera → tracking → effects pipeline → HUD
// Handles lifecycle, frame loop, module coordination

import { Camera, STATE as CamState } from './capture/camera.js';
import { FaceTracker } from './tracking/factory.js';
import { FaceOverlay } from './tracking/overlay.js';
import { Registry } from './effects/registry.js';
import { Pipeline } from './effects/pipeline.js';
import { AudioAnalyzer } from './audio/analyzer.js';
import { HUD } from './ui/hud.js';
import { SettingsPanel } from './ui/settings.js';
import { Config } from './config.js';

// Effect modules (register themselves)
import * as stippleEffect from './effects/stipple.js';
import * as risographEffect from './effects/risograph.js';
import * as cyanotypeEffect from './effects/cyanotype.js';

// --- Splash screen helpers ---
const splash = document.getElementById('splash');
const splashStatus = document.getElementById('splash-status');
const startBtn = document.getElementById('start-btn');

function setStatus(msg) {
    if (splashStatus) splashStatus.textContent = msg;
    console.log('[wxll.hx]', msg);
}

function hideSplash() {
    if (splash) {
        splash.classList.add('hidden');
        setTimeout(() => { splash.style.display = 'none'; }, 400);
    }
}

class App {
    constructor() {
        // DOM refs
        this.video = document.getElementById('video');
        this.canvas = document.getElementById('output');
        this.overlayCanvas = document.getElementById('overlay');
        this.container = document.getElementById('app');

        // State
        this._running = false;
        this._frameId = null;
        this._camState = CamState.DISCONNECTED;
        this._landmarksAvailable = false;

        // Modules (initialized in init())
        this.config = null;
        this.camera = null;
        this.tracker = null;
        this.overlay = null;
        this.registry = null;
        this.pipeline = null;
        this.audio = null;
        this.hud = null;
        this.settings = null;
    }

    async init() {
        // 1. Load persisted config
        setStatus('loading config…');
        this.config = new Config();
        this.config.load();

        // 2. Set up effect registry
        setStatus('registering effects…');
        this.registry = new Registry();
        this.registry.register(stippleEffect);
        this.registry.register(risographEffect);
        this.registry.register(cyanotypeEffect);

        // Restore last used effect
        const lastFx = this.config.get('currentEffect');
        if (lastFx) this.registry.setCurrent(lastFx);

        // 3. Initialize WebGL pipeline
        setStatus('compiling shaders…');
        this.pipeline = new Pipeline(this.canvas, this.registry);
        const pipelineReady = await this.pipeline.init();
        if (!pipelineReady) {
            this._showFallback();
            setStatus('WebGL not available — try a different browser');
            return;
        }

        // 4. Set initial effect
        this.pipeline.setEffect(this.registry.current);

        // 5. Init face tracker (runs async, may fail gracefully)
        setStatus('loading face tracking…');
        this.tracker = new FaceTracker();
        this.tracker.init(); // fire-and-forget; returns null until ready

        // 6. Init face overlay
        this.overlay = new FaceOverlay(this.overlayCanvas);
        this.overlay.visible = this.config.get('showMesh');

        // 7. Init audio analyzer
        this.audio = new AudioAnalyzer();

        // 8. Init UI
        this.hud = new HUD(this.container);
        this.hud.visible = this.config.get('showHud');
        this.settings = new SettingsPanel(this.container, this.config, this.registry);

        // 9. Wire config → live updates
        this._wireConfig();

        // 10. Init camera
        this.camera = new Camera(this.video);
        this.camera
            .on('state', (s) => {
                this._camState = s;
            })
            .on('connect', (stream) => {
                this.audio.connect(stream);
                this._syncCanvasSize();
                // Hide splash once camera is live and rendering
                setTimeout(hideSplash, 300);
            })
            .on('disconnect', () => {
                this.audio.disconnect();
                setStatus('camera disconnected — retrying…');
            })
            .on('cameraFailed', () => {
                setStatus('camera not available — check permissions');
            })
            .on('permissionDenied', () => {
                setStatus('camera permission denied — allow in browser settings');
            })
            .on('retryScheduled', (attempt, delay) => {
                setStatus(`camera retry ${attempt} in ${(delay/1000).toFixed(0)}s…`);
            });

        // 11. Start frame loop (renders even without camera — shows black)
        this._running = true;
        this._loop(performance.now());

        // 12. Start camera (some browsers require user gesture)
        setStatus('requesting camera…');
        try {
            await this.camera.start();
        } catch (e) {
            // Camera start failed — show start button for user gesture
            setStatus('click "Start Camera" to begin');
            if (startBtn) {
                startBtn.style.display = 'block';
                startBtn.onclick = async () => {
                    startBtn.style.display = 'none';
                    setStatus('requesting camera…');
                    try {
                        await this.camera.start();
                    } catch (e2) {
                        setStatus('camera failed: ' + e2.message);
                    }
                };
            }
        }

        console.log('wxll.hx initialized');
    }

    _wireConfig() {
        this.config.on('showMesh', (v) => {
            this.overlay.visible = v;
        });
        this.config.on('showHud', (v) => {
            this.hud.visible = v;
            if (v) this.hud.show();
            else this.hud.hide();
        });
        this.config.on('currentEffect', (name) => {
            this.registry.setCurrent(name);
            this.pipeline.setEffect(name);
        });
        this.config.on('mirror', () => this._syncCanvasSize());
    }

    _syncCanvasSize() {
        const vw = this.video.videoWidth || 1280;
        const vh = this.video.videoHeight || 720;

        this.canvas.width = vw;
        this.canvas.height = vh;

        this.overlayCanvas.width = vw;
        this.overlayCanvas.height = vh;

        if (this.pipeline) {
            this.pipeline.resize(vw, vh);
        }
    }

    _loop(timestamp) {
        if (!this._running) return;

        this._frameId = requestAnimationFrame((t) => this._loop(t));

        // Face tracking (async-safe — null if not ready)
        const landmarks = this.tracker.detect(this.video, timestamp);
        this._landmarksAvailable = landmarks !== null && landmarks.length > 0;

        // Draw face overlay
        this.overlay.draw(landmarks, this.video.videoWidth, this.video.videoHeight);

        // Collect params from config
        const params = this.config.export();

        // Process effects pipeline
        if (this.pipeline) {
            this.pipeline.process(
                this.video,
                this._landmarksAvailable ? landmarks : null,
                params,
                this.audio ? this.audio.bands : null
            );
        }

        // Update HUD
        if (this.hud) {
            this.hud.tick(timestamp);
            this.hud.update(
                this.registry.current,
                this._camState,
                this._landmarksAvailable
            );
        }
    }

    _showFallback() {
        const overlay = document.createElement('div');
        overlay.style.cssText = `
            position: absolute; inset: 0;
            display: flex; align-items: center; justify-content: center;
            background: #111; color: #f66;
            font-family: monospace; font-size: 16px;
            z-index: 300;
        `;
        overlay.textContent = 'WebGL not available — try Chrome or Edge';
        this.container.appendChild(overlay);
    }

    destroy() {
        this._running = false;
        if (this._frameId) cancelAnimationFrame(this._frameId);
        if (this.camera) this.camera.stop();
        if (this.tracker) this.tracker.close();
        if (this.pipeline) this.pipeline.dispose();
        if (this.audio) this.audio.disconnect();
        if (this.hud) this.hud.destroy();
    }
}

// Boot
const app = new App();
app.init().catch(e => {
    console.error('App init failed:', e);
    setStatus('failed: ' + e.message);
});

// Expose for debugging
window.__app = app;

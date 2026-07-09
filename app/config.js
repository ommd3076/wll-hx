// Settings persistence — localStorage in browser, JSON file fallback
// Settings auto-save on every change (debounced)

const STORAGE_KEY = 'wxll-hx-config';

const DEFAULTS = {
    // Camera
    cameraDeviceId: null,

    // Display
    mirror: true,
    showHud: true,
    showMesh: false,

    // Current effect
    currentEffect: 'stipple',

    // Stipple params
    dotSize: 4.0,
    density: 0.85,
    inkColor: [0.0, 0.0, 0.0],      // RGB
    paperColor: [1.0, 1.0, 1.0],

    // Risograph params
    ink1Color: [0.95, 0.2, 0.4],    // fluorescent pink
    ink2Color: [0.1, 0.1, 0.4],     // navy
    angleOffset: 0.0,

    // Cyanotype params
    exposure: 1.2,
    contrast: 0.6,
    vignetteStrength: 0.3,
    grainAmount: 0.5,
    toneColor: [0.2, 0.4, 0.7],     // Prussian blue

    // Audio
    audioReactive: false,
    audioReactivity: 0.5,
};

export class Config {
    constructor() {
        this._data = { ...DEFAULTS };
        this._saveTimer = null;
        this._listeners = new Map();
        this._loaded = false;
    }

    get defaults() { return DEFAULTS; }

    on(key, fn) {
        if (!this._listeners.has(key)) this._listeners.set(key, []);
        this._listeners.get(key).push(fn);
        return this;
    }

    _notify(key, value) {
        const handlers = this._listeners.get(key);
        if (handlers) handlers.forEach(fn => fn(value));
    }

    get(key) {
        return this._data[key];
    }

    set(key, value) {
        // Validate color arrays
        if (Array.isArray(value) && value.length === 3) {
            value = value.map(v => Math.max(0, Math.min(1, v)));
        }
        this._data[key] = value;
        this._notify(key, value);
        this._scheduleSave();
    }

    setAll(obj) {
        for (const [key, value] of Object.entries(obj)) {
            if (key in DEFAULTS) {
                this._data[key] = value;
                this._notify(key, value);
            }
        }
        this._scheduleSave();
    }

    load() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                this.setAll(parsed);
            }
        } catch (e) {
            // localStorage unavailable or corrupt — use defaults
            console.warn('Config load failed, using defaults:', e);
        }
        this._loaded = true;
        return this;
    }

    reset() {
        this._data = { ...DEFAULTS };
        for (const key of Object.keys(DEFAULTS)) {
            this._notify(key, this._data[key]);
        }
        this._scheduleSave();
    }

    export() {
        return { ...this._data };
    }

    _scheduleSave() {
        clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(() => this._save(), 300);
    }

    _save() {
        if (!this._loaded) return;
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this._data));
        } catch (e) {
            console.warn('Config save failed:', e);
        }
    }
}

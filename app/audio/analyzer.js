// Web Audio frequency analyzer — feeds uniform data to shaders
// Gracefully handles absent audio device by returning silence

const BAND_COUNT = 16;

export class AudioAnalyzer {
    constructor() {
        this.ctx = null;
        this.analyser = null;
        this.source = null;
        this._bands = new Float32Array(BAND_COUNT);
        this._smoothBands = new Float32Array(BAND_COUNT);
        this._smoothing = 0.7;
        this._running = false;
        this._connected = false;
    }

    get bands() { return this._smoothBands; }
    get connected() { return this._connected; }

    connect(stream) {
        try {
            this.ctx = new (window.AudioContext || window.webkitAudioContext)();
            this.source = this.ctx.createMediaStreamSource(stream);
            this.analyser = this.ctx.createAnalyser();
            this.analyser.fftSize = 256;
            this.analyser.smoothingTimeConstant = 0.8;
            this.source.connect(this.analyser);
            // Never connect to destination — no speaker output
            this._connected = true;
            this._running = true;
            this._tick();
        } catch (e) {
            console.warn('Audio analyzer init failed:', e);
            this._connected = false;
        }
    }

    disconnect() {
        this._running = false;
        if (this.source) {
            this.source.disconnect();
            this.source = null;
        }
        if (this.analyser) {
            this.analyser.disconnect();
            this.analyser = null;
        }
        if (this.ctx) {
            this.ctx.close().catch(() => {});
            this.ctx = null;
        }
        this._connected = false;
        this._smoothBands.fill(0);
    }

    _tick() {
        if (!this._running || !this._connected) return;

        const bufferLength = this.analyser.frequencyBinCount;
        const dataArray = new Uint8Array(bufferLength);
        this.analyser.getByteFrequencyData(dataArray);

        // Downsample 128 bins → 16 bands
        const binSize = bufferLength / BAND_COUNT;
        for (let i = 0; i < BAND_COUNT; i++) {
            let sum = 0;
            const start = Math.floor(i * binSize);
            const end = Math.floor((i + 1) * binSize);
            for (let j = start; j < end; j++) {
                sum += dataArray[j] / 255;
            }
            this._bands[i] = sum / (end - start);
        }

        // EMA smooth
        const s = this._smoothing;
        for (let i = 0; i < BAND_COUNT; i++) {
            this._smoothBands[i] = s * this._smoothBands[i] + (1 - s) * this._bands[i];
        }

        requestAnimationFrame(() => this._tick());
    }
}

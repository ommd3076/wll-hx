// Microphone analysis for audio reactivity. Only requested when the setting is on.
// Any failure leaves the state "off" and changes nothing else. Nothing reaches the speakers.

import { bandEdges, bandLevels, overallLevel, smoothLevel, BAND_COUNT } from './lib/audio-math.js';

export class Microphone {
    constructor({ onState, mediaDevices = navigator.mediaDevices, AudioCtx = globalThis.AudioContext }) {
        this.onState = onState;
        this.media = mediaDevices;
        this.AudioCtx = AudioCtx;
        this.state = 'off';
        this.stream = null;
        this.ctx = null;
        this.analyser = null;
        this.bins = null;
        this.edges = null;
        this.bands = new Float32Array(BAND_COUNT);
        this.level = 0;
        this.token = 0;
    }

    setState(state) {
        if (this.state === state) return;
        this.state = state;
        this.onState(state);
    }

    get connected() {
        return this.state === 'on';
    }

    async enable() {
        if (this.state === 'on' || this.state === 'starting') return;
        const token = ++this.token;
        this.setState('starting');
        try {
            if (!this.media || !this.media.getUserMedia || !this.AudioCtx) throw new Error('no audio');
            const stream = await this.media.getUserMedia({
                audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
                video: false,
            });
            if (token !== this.token) {
                for (const t of stream.getTracks()) t.stop();
                return;
            }
            const ctx = new this.AudioCtx();
            const source = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            analyser.smoothingTimeConstant = 0.6;
            source.connect(analyser);
            // The analyser is never connected to the destination: no sound is played.
            this.stream = stream;
            this.ctx = ctx;
            this.analyser = analyser;
            this.bins = new Uint8Array(analyser.frequencyBinCount);
            this.edges = bandEdges(analyser.frequencyBinCount, ctx.sampleRate, analyser.fftSize, BAND_COUNT);
            for (const t of stream.getTracks()) {
                t.addEventListener('ended', () => this.disable());
            }
            this.setState('on');
            if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => {});
        } catch (_err) {
            this._release();
            this.setState('off');
        }
    }

    _release() {
        if (this.stream) {
            for (const t of this.stream.getTracks()) t.stop();
        }
        if (this.ctx && this.ctx.close) this.ctx.close().catch(() => {});
        this.stream = null;
        this.ctx = null;
        this.analyser = null;
        this.bins = null;
        this.edges = null;
        this.level = 0;
        this.bands.fill(0);
    }

    disable() {
        this.token += 1;
        this._release();
        this.setState('off');
    }

    // Reads the spectrum and returns the smoothed overall level, 0 to 1.
    sample() {
        if (!this.analyser || !this.bins) return this.level;
        this.analyser.getByteFrequencyData(this.bins);
        const raw = bandLevels(this.bins, this.edges);
        for (let i = 0; i < raw.length; i += 1) {
            this.bands[i] = smoothLevel(this.bands[i], raw[i]);
        }
        this.level = smoothLevel(this.level, overallLevel(this.bands));
        return this.level;
    }

    // Resumes a context the browser started suspended, after a user gesture.
    resumeOnGesture() {
        if (this.ctx && this.ctx.state === 'suspended' && this.ctx.resume) this.ctx.resume().catch(() => {});
    }
}

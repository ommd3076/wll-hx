// Audio maths: frequency bands from an analyser spectrum, levels, and the modulation amount.

export const BAND_COUNT = 8;
export const LOW_HZ = 80;
export const HIGH_HZ = 8000;

// Logarithmically spaced bins, as [start, end) pairs over the spectrum.
export function bandEdges(binCount, sampleRate, fftSize, bandCount = BAND_COUNT) {
    const nyquist = sampleRate / 2;
    const binHz = nyquist / binCount;
    const top = Math.min(HIGH_HZ, nyquist);
    const edges = [];
    const ratio = Math.pow(top / LOW_HZ, 1 / bandCount);
    for (let b = 0; b < bandCount; b += 1) {
        const loHz = LOW_HZ * ratio ** b;
        const hiHz = LOW_HZ * ratio ** (b + 1);
        const start = Math.min(binCount - 1, Math.max(0, Math.floor(loHz / binHz)));
        const end = Math.min(binCount, Math.max(start + 1, Math.ceil(hiHz / binHz)));
        edges.push([start, end]);
    }
    return edges;
}

// Mean level of each band, 0 to 1, from 0..255 spectrum bytes.
export function bandLevels(bins, edges) {
    const out = new Float32Array(edges.length);
    for (let b = 0; b < edges.length; b += 1) {
        const [start, end] = edges[b];
        let sum = 0;
        for (let i = start; i < end; i += 1) sum += bins[i] || 0;
        out[b] = end > start ? sum / (end - start) / 255 : 0;
    }
    return out;
}

export function overallLevel(levels) {
    if (levels.length === 0) return 0;
    let sum = 0;
    for (const v of levels) sum += v;
    return sum / levels.length;
}

// Quick rise, slow fall, so the picture reacts to a beat and settles again.
export function smoothLevel(prev, next, rise = 0.6, fall = 0.12) {
    const k = next > prev ? rise : fall;
    return prev + (next - prev) * k;
}

const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

// The amount an effect uses: 0 unless audio is on and connected.
export function modulation({ on, connected, reactivity, level }) {
    if (!on || !connected) return 0;
    return clamp01(reactivity) * clamp01(level);
}

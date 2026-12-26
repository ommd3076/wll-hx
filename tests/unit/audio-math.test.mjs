import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bandEdges, bandLevels, BAND_COUNT, modulation, overallLevel, smoothLevel } from '../../app/lib/audio-math.js';

test('band edges are ordered, non-empty and inside the spectrum', () => {
    const edges = bandEdges(128, 48000, 256, BAND_COUNT);
    assert.equal(edges.length, BAND_COUNT);
    let prevEnd = 0;
    for (const [start, end] of edges) {
        assert.ok(start >= 0 && end <= 128 && end > start, `band ${start}-${end}`);
        assert.ok(start >= prevEnd - 1, 'bands do not run backwards');
        prevEnd = end;
    }
});

test('band levels are means of the bytes, scaled to 0..1', () => {
    const bins = new Uint8Array(8);
    bins.fill(255, 0, 4);
    const levels = bandLevels(bins, [[0, 4], [4, 8]]);
    assert.equal(levels[0], 1);
    assert.equal(levels[1], 0);
    assert.equal(overallLevel(levels), 0.5);
});

test('smoothing rises faster than it falls', () => {
    const up = smoothLevel(0, 1);
    const down = smoothLevel(1, 0);
    assert.ok(up > 0.5, 'quick rise');
    assert.ok(1 - down < 0.2, 'slow fall');
});

test('modulation is zero when audio is off or not connected, whatever the level', () => {
    assert.equal(modulation({ on: false, connected: true, reactivity: 1, level: 1 }), 0);
    assert.equal(modulation({ on: true, connected: false, reactivity: 1, level: 1 }), 0);
    assert.equal(modulation({ on: true, connected: true, reactivity: 0, level: 1 }), 0);
});

test('modulation scales by reactivity and level and stays in 0..1', () => {
    assert.equal(modulation({ on: true, connected: true, reactivity: 0.5, level: 0.5 }), 0.25);
    assert.equal(modulation({ on: true, connected: true, reactivity: 2, level: 3 }), 1);
    assert.equal(modulation({ on: true, connected: true, reactivity: NaN, level: 1 }), 0);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    HAND_HOLD_MS, QuadHold, isSimpleQuad, isThinStrip, mirrorQuad, orderCorners, signedArea, smoothQuad, stripWidth,
} from '../../app/lib/hand-window.js';

const pts = (...xy) => xy.map(([x, y]) => ({ x, y }));

test('corner ordering turns any four points into a simple counter-clockwise outline', () => {
    // A bow tie in input order: a naive order would cross itself.
    const input = pts([0.2, 0.2], [0.8, 0.8], [0.8, 0.2], [0.2, 0.8]);
    const ordered = orderCorners(input);
    assert.equal(ordered.length, 4);
    assert.ok(isSimpleQuad(ordered), 'ordered outline does not cross itself');
    assert.ok(signedArea(ordered) > 0, 'counter-clockwise');
    assert.ok(Math.abs(signedArea(ordered)) > 0.35, 'keeps the full area of the square');
});

test('corner ordering refuses anything but four finite points', () => {
    assert.equal(orderCorners(pts([0, 0], [1, 1], [1, 0])), null);
    assert.equal(orderCorners([{ x: 0, y: 0 }, { x: NaN, y: 1 }, { x: 1, y: 0 }, { x: 1, y: 1 }]), null);
});

test('a bow-tie quadrilateral is reported as not simple', () => {
    const bow = pts([0, 0], [1, 1], [1, 0], [0, 1]);
    assert.equal(isSimpleQuad(bow), false);
    assert.equal(isSimpleQuad(orderCorners(bow)), true);
});

test('thin strips are detected and wide shapes are not', () => {
    const strip = orderCorners(pts([0.1, 0.5], [0.9, 0.505], [0.9, 0.51], [0.1, 0.5]));
    assert.equal(isThinStrip(strip), true);
    assert.ok(stripWidth(strip) < 0.02);
    const box = orderCorners(pts([0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]));
    assert.equal(isThinStrip(box), false);
    assert.ok(Math.abs(stripWidth(box) - 0.64 / Math.hypot(0.8, 0.8)) < 1e-9);
});

test('a shape is held for 300 ms when the hands are lost, then dropped', () => {
    const hold = new QuadHold();
    const q = orderCorners(pts([0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]));
    assert.equal(hold.update(q, 1000), q);
    assert.equal(hold.update(null, 1000 + HAND_HOLD_MS), q, 'still held at exactly 300 ms');
    assert.equal(hold.update(null, 1000 + HAND_HOLD_MS + 1), null, 'dropped after 300 ms');
    assert.equal(hold.update(null, 1400), null, 'stays dropped');
});

test('hold does nothing when no shape was ever seen', () => {
    assert.equal(new QuadHold().update(null, 5), null);
});

test('mirroring flips x only, and only when mirror is on', () => {
    const q = pts([0.1, 0.2], [0.9, 0.2], [0.9, 0.8], [0.1, 0.8]);
    const m = mirrorQuad(q, true);
    assert.deepEqual(m[0], { x: 0.9, y: 0.2 });
    assert.deepEqual(mirrorQuad(q, false), q);
    assert.notEqual(mirrorQuad(q, false), q, 'returns a copy');
});

test('smoothing moves corners a fraction of the way and starts without lag', () => {
    const a = pts([0, 0], [1, 0], [1, 1], [0, 1]);
    const b = pts([0.5, 0], [1, 0], [1, 1], [0, 1]);
    assert.deepEqual(smoothQuad(null, b), b);
    const s = smoothQuad(a, b, 0.5);
    assert.deepEqual(s[0], { x: 0.25, y: 0 });
    assert.equal(smoothQuad(a, null), null);
});

import { cornersFromHands, insideQuad, toDisplayQuad } from '../../app/lib/hand-window.js';

// Builds 21 landmarks with the index tip and thumb tip placed where the test wants them.
function hand(index, thumb) {
    const lm = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5 }));
    lm[4] = { x: thumb[0], y: thumb[1] };
    lm[8] = { x: index[0], y: index[1] };
    return lm;
}

test('hands pair as index A, index B, thumb B, thumb A when that is simple', () => {
    const a = hand([0.2, 0.2], [0.2, 0.4]);
    const b = hand([0.8, 0.2], [0.8, 0.4]);
    const q = cornersFromHands(a, b);
    assert.deepEqual(q, pts([0.2, 0.2], [0.8, 0.2], [0.8, 0.4], [0.2, 0.4]));
    assert.ok(isSimpleQuad(q));
});

test('pairing falls back to the angle order when the paired outline would cross', () => {
    const a = hand([0.2, 0.2], [0.8, 0.8]);
    const b = hand([0.8, 0.2], [0.2, 0.8]);
    const q = cornersFromHands(a, b);
    assert.ok(isSimpleQuad(q), 'simple outline');
    assert.ok(Math.abs(signedArea(q)) > 0.35);
});

test('no quadrilateral without two hands', () => {
    assert.equal(cornersFromHands(hand([0.2, 0.2], [0.2, 0.4]), null), null);
    assert.equal(cornersFromHands([], []), null);
});

test('display space flips y and mirrors x only when the picture is mirrored', () => {
    const q = pts([0.1, 0.2], [0.9, 0.2], [0.9, 0.8], [0.1, 0.8]);
    assert.deepEqual(toDisplayQuad(q, false)[0], { x: 0.1, y: 0.8 });
    assert.deepEqual(toDisplayQuad(q, true)[0], { x: 0.9, y: 0.8 });
});

test('inside test is exact for both windings and for a thin strip', () => {
    const box = pts([0, 0], [1, 0], [1, 1], [0, 1]);
    assert.equal(insideQuad(box, { x: 0.5, y: 0.5 }), true);
    assert.equal(insideQuad(box, { x: 1.01, y: 0.5 }), false);
    assert.equal(insideQuad([...box].reverse(), { x: 0.5, y: 0.5 }), true);
    const strip = pts([0.1, 0.5], [0.9, 0.5], [0.9, 0.503], [0.1, 0.503]);
    assert.equal(insideQuad(strip, { x: 0.5, y: 0.5015 }), true);
    assert.equal(insideQuad(strip, { x: 0.5, y: 0.504 }), false);
});

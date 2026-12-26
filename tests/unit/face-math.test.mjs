import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    boundingCircle, DETECT_INTERVAL_MS, EMPTY_FACE, faceUniforms, meshPoint, mirrorX,
    shouldDetect, smoothFace,
} from '../../app/lib/face-math.js';

test('detection runs at most 15 times per second', () => {
    assert.equal(shouldDetect(0, null), true);
    assert.equal(shouldDetect(10, 0), false);
    assert.equal(shouldDetect(DETECT_INTERVAL_MS - 1, 0), false);
    assert.equal(shouldDetect(DETECT_INTERVAL_MS, 0), true);
    let runs = 0;
    let last = null;
    for (let t = 0; t <= 1000; t += 1000 / 60) {
        if (shouldDetect(t, last)) {
            runs += 1;
            last = t;
        }
    }
    assert.ok(runs <= 16, `ran ${runs} times in one second`);
    assert.ok(runs >= 14, `ran only ${runs} times in one second`);
});

test('a bounding circle covers the landmarks, centred, with the frame aspect applied', () => {
    const points = [
        { x: 0.4, y: 0.3 },
        { x: 0.6, y: 0.3 },
        { x: 0.4, y: 0.7 },
        { x: 0.6, y: 0.7 },
        { x: 0.5, y: 0.5 },
    ];
    const c = boundingCircle(points, 16 / 9);
    assert.ok(Math.abs(c.x - 0.5) < 1e-9);
    assert.ok(Math.abs(c.y - 0.5) < 1e-9, 'y is flipped into texture space');
    // Height 0.4 and width 0.2 * 16/9 = 0.3556: the larger is the height, with a 15 % margin.
    assert.ok(Math.abs(c.radius - 0.2 * 1.15) < 1e-9);
});

test('a bounding circle needs points and ignores bad coordinates', () => {
    assert.equal(boundingCircle([], 1), null);
    assert.equal(boundingCircle(null, 1), null);
    assert.equal(boundingCircle([{ x: NaN, y: 0.2 }], 1), null);
    const c = boundingCircle([{ x: NaN, y: 0 }, { x: 0.2, y: 0.2 }, { x: 0.4, y: 0.4 }], 1);
    assert.ok(Math.abs(c.x - 0.3) < 1e-9);
});

test('smoothing moves toward the sample and fades confidence when the face is lost', () => {
    let f = { ...EMPTY_FACE };
    f = smoothFace(f, { x: 0.2, y: 0.2, radius: 0.1 });
    assert.equal(f.confidence, 1, 'a first sighting is taken at once');
    f = smoothFace(f, { x: 0.8, y: 0.8, radius: 0.3 }, 0.5);
    assert.ok(Math.abs(f.x - 0.5) < 1e-9);
    assert.ok(Math.abs(f.radius - 0.2) < 1e-9);
    let lost = f;
    for (let i = 0; i < 20; i += 1) lost = smoothFace(lost, null, 0.35);
    assert.equal(lost.confidence, 0, 'no face means zero confidence');
});

test('mirroring flips the face centre and the mesh together', () => {
    assert.equal(mirrorX(0.2, true), 0.8);
    assert.equal(mirrorX(0.2, false), 0.2);
    const face = { x: 0.3, y: 0.6, radius: 0.2, confidence: 1 };
    assert.deepEqual(faceUniforms(face, true).center, [0.7, 0.6]);
    assert.deepEqual(faceUniforms(face, false).center, [0.3, 0.6]);
    const rect = { x: 100, y: 0, w: 800, h: 600 };
    const p = meshPoint({ x: 0.25, y: 0.5 }, rect, true);
    assert.equal(p.x, 100 + 0.75 * 800);
    assert.equal(p.y, 300);
});

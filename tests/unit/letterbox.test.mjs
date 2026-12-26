import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canvasBacking, fitRect } from '../../app/lib/letterbox.js';

test('a 4:3 frame in a 16:9 canvas is pillarboxed and centred', () => {
    assert.deepEqual(fitRect(640, 480, 1280, 720), { x: 160, y: 0, w: 960, h: 720 });
});

test('a 16:9 frame in a portrait phone canvas is letterboxed and centred', () => {
    assert.deepEqual(fitRect(1280, 720, 375, 812), { x: 0, y: 300, w: 375, h: 211 });
});

test('an exact fit fills the canvas', () => {
    assert.deepEqual(fitRect(640, 360, 1280, 720), { x: 0, y: 0, w: 1280, h: 720 });
});

test('odd sizes never overflow the destination', () => {
    for (const [sw, sh, dw, dh] of [[321, 240, 1000, 563], [1920, 1080, 375, 812], [7, 5, 3, 3]]) {
        const r = fitRect(sw, sh, dw, dh);
        assert.ok(r.x >= 0 && r.y >= 0, 'origin inside');
        assert.ok(r.x + r.w <= dw && r.y + r.h <= dh, `fits ${sw}x${sh} into ${dw}x${dh}`);
    }
});

test('missing sizes give an empty rectangle', () => {
    assert.deepEqual(fitRect(0, 480, 1280, 720), { x: 0, y: 0, w: 0, h: 0 });
    assert.deepEqual(fitRect(640, 480, 0, 720), { x: 0, y: 0, w: 0, h: 0 });
});

test('canvas backing store is capped at 1280 by 720 and keeps the window aspect', () => {
    assert.deepEqual(canvasBacking(1920, 1080, 1), { w: 1280, h: 720 });
    assert.deepEqual(canvasBacking(375, 812, 2), { w: 332, h: 720 });
    assert.deepEqual(canvasBacking(800, 600, 1), { w: 800, h: 600 });
});

test('a bad device pixel ratio is treated as 1', () => {
    assert.deepEqual(canvasBacking(400, 300, 0), { w: 400, h: 300 });
});

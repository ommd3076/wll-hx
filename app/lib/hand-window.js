// Hand window: the quadrilateral formed by the thumb tip (landmark 4) and index tip (landmark 8)
// of two hands. Pure functions, no DOM, no GL. Coordinates are normalised 0..1 picture space.

export const HAND_HOLD_MS = 300;
export const THIN_STRIP_MIN_WIDTH = 0.02;

// Orders four points counter-clockwise around their centroid, so the outline never crosses itself.
// Returns null unless there are exactly four finite points.
export function orderCorners(points) {
    if (!Array.isArray(points) || points.length !== 4) return null;
    for (const p of points) {
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    }
    const cx = points.reduce((s, p) => s + p.x, 0) / 4;
    const cy = points.reduce((s, p) => s + p.y, 0) / 4;
    const byAngle = points
        .map((p) => ({ x: p.x, y: p.y, a: Math.atan2(p.y - cy, p.x - cx) }))
        .sort((a, b) => a.a - b.a);
    return byAngle.map(({ x, y }) => ({ x, y }));
}

// Signed area (shoelace). Positive for counter-clockwise outlines.
export function signedArea(quad) {
    let s = 0;
    for (let i = 0; i < quad.length; i += 1) {
        const a = quad[i];
        const b = quad[(i + 1) % quad.length];
        s += a.x * b.y - b.x * a.y;
    }
    return s / 2;
}

function cross(o, a, b) {
    return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function segmentsCross(p1, p2, p3, p4) {
    const d1 = cross(p3, p4, p1);
    const d2 = cross(p3, p4, p2);
    const d3 = cross(p1, p2, p3);
    const d4 = cross(p1, p2, p4);
    return d1 * d2 < 0 && d3 * d4 < 0;
}

// True when the outline is a simple polygon: the two pairs of opposite edges do not cross.
export function isSimpleQuad(quad) {
    if (!Array.isArray(quad) || quad.length !== 4) return false;
    const [a, b, c, d] = quad;
    if (segmentsCross(a, b, c, d) || segmentsCross(b, c, d, a)) return false;
    return Math.abs(signedArea(quad)) > 0;
}

// The shape is a thin strip when its area is small compared with its longest edge.
// The width is area divided by the longest diagonal, which is the thickness across the strip.
export function stripWidth(quad) {
    const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const diag = Math.max(d(quad[0], quad[2]), d(quad[1], quad[3]));
    if (diag === 0) return 0;
    return Math.abs(signedArea(quad)) / diag;
}

export function isThinStrip(quad) {
    return stripWidth(quad) < THIN_STRIP_MIN_WIDTH;
}

// Mirrors the quadrilateral horizontally when the picture is shown mirrored.
export function mirrorQuad(quad, mirror) {
    if (!mirror) return quad.map((p) => ({ x: p.x, y: p.y }));
    return quad.map((p) => ({ x: 1 - p.x, y: p.y }));
}

// Light smoothing: each corner moves a fraction alpha of the way to its new position.
// Without a previous shape the new shape is taken as it is.
export function smoothQuad(prev, next, alpha = 0.6) {
    if (!next) return null;
    if (!prev) return next.map((p) => ({ x: p.x, y: p.y }));
    return next.map((p, i) => ({
        x: prev[i].x + (p.x - prev[i].x) * alpha,
        y: prev[i].y + (p.y - prev[i].y) * alpha,
    }));
}

// Keeps the last shape for HAND_HOLD_MS after the hands are lost, then returns null.
export class QuadHold {
    constructor(holdMs = HAND_HOLD_MS) {
        this.holdMs = holdMs;
        this.last = null;
        this.lastSeenAt = -Infinity;
    }

    // quad: the detected shape at time now (ms), or null when no hands are seen.
    update(quad, now) {
        if (quad) {
            this.last = quad;
            this.lastSeenAt = now;
            return quad;
        }
        if (this.last && now - this.lastSeenAt <= this.holdMs) return this.last;
        this.last = null;
        return null;
    }
}

// Landmark indexes used for the window corners.
export const THUMB_TIP = 4;
export const INDEX_TIP = 8;

// Pairs the tips of two hands: index A to index B, thumb B to thumb A. The order is used as it is
// when that outline is simple; otherwise the four points are ordered by angle instead.
// handA and handB are arrays of landmarks ({x, y}, 0..1 picture space). Returns null without two hands.
export function cornersFromHands(handA, handB) {
    if (!handA || !handB || handA.length <= INDEX_TIP || handB.length <= INDEX_TIP) return null;
    const pick = (p) => ({ x: p.x, y: p.y });
    const paired = [
        pick(handA[INDEX_TIP]),
        pick(handB[INDEX_TIP]),
        pick(handB[THUMB_TIP]),
        pick(handA[THUMB_TIP]),
    ];
    if (!paired.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
    if (isSimpleQuad(paired) && Math.abs(signedArea(paired)) > 0) return paired;
    return orderCorners(paired);
}

// Converts a picture-space quad (y down, from the camera) into the shader's display space:
// y is flipped to match the texture upload, and x is mirrored when the picture is mirrored.
export function toDisplayQuad(quad, mirror) {
    return quad.map((p) => ({ x: mirror ? 1 - p.x : p.x, y: 1 - p.y }));
}

// Inside test with the same rule as the shader: a point is inside when it is on the same side of
// all four edges. Works for either winding.
export function insideQuad(quad, p) {
    let pos = false;
    let neg = false;
    for (let i = 0; i < 4; i += 1) {
        const a = quad[i];
        const b = quad[(i + 1) % 4];
        const c = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
        if (c > 0) pos = true;
        if (c < 0) neg = true;
    }
    return !(pos && neg);
}

// MediaPipe hand skeleton: pairs of landmark indexes joined by a thin line.
export const HAND_CONNECTIONS = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17],
];

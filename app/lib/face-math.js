// Face maths: detection pacing, bounding circle, smoothing and mirroring.
// Stored face values are in the video frame's own space: x from the left, y from the bottom
// (texture space, as the shaders read it). Mirroring is applied when the uniforms are built,
// so changing the mirror setting never needs a new detection.

export const DETECT_RATE_HZ = 15;
export const DETECT_INTERVAL_MS = 1000 / DETECT_RATE_HZ;
export const SMOOTH_ALPHA = 0.35;
export const CIRCLE_MARGIN = 1.15;
export const EMPTY_FACE = Object.freeze({ x: 0.5, y: 0.5, radius: 0, confidence: 0 });

export function shouldDetect(now, lastAt) {
    if (lastAt === null || lastAt === undefined) return true;
    return now - lastAt >= DETECT_INTERVAL_MS;
}

// Points are normalised landmarks (x across the frame, y down the frame).
// frameAspect is frame width over height, so the radius is in frame-height units.
export function boundingCircle(points, frameAspect) {
    if (!points || points.length === 0) return null;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of points) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    }
    if (!Number.isFinite(minX)) return null;
    const width = (maxX - minX) * frameAspect;
    const height = maxY - minY;
    return {
        x: (minX + maxX) / 2,
        y: 1 - (minY + maxY) / 2,
        radius: (Math.max(width, height) / 2) * CIRCLE_MARGIN,
    };
}

export function smoothFace(prev, sample, alpha = SMOOTH_ALPHA) {
    const a = Math.min(1, Math.max(0, alpha));
    if (!sample) {
        const fading = prev.confidence * (1 - a);
        return { ...prev, confidence: fading < 0.01 ? 0 : fading };
    }
    if (prev.confidence <= 0.01) {
        return { x: sample.x, y: sample.y, radius: sample.radius, confidence: 1 };
    }
    return {
        x: prev.x + (sample.x - prev.x) * a,
        y: prev.y + (sample.y - prev.y) * a,
        radius: prev.radius + (sample.radius - prev.radius) * a,
        confidence: prev.confidence + (1 - prev.confidence) * a,
    };
}

export function mirrorX(x, mirror) {
    return mirror ? 1 - x : x;
}

// Uniform values for the shaders, mirrored when the picture is mirrored.
export function faceUniforms(face, mirror) {
    return {
        center: [mirrorX(face.x, mirror), face.y],
        radius: face.radius,
        confidence: face.confidence,
    };
}

// Canvas pixel for a normalised landmark, inside the letterbox rectangle.
export function meshPoint(point, rect, mirror) {
    return {
        x: rect.x + mirrorX(point.x, mirror) * rect.w,
        y: rect.y + point.y * rect.h,
    };
}

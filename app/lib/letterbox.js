// Letterbox maths: fit the video frame inside the canvas, and size the canvas backing store.

export const CANVAS_LIMIT = { w: 1280, h: 720 };

// Largest rectangle with the source aspect ratio that fits in the destination, centred.
export function fitRect(srcW, srcH, dstW, dstH) {
    if (!(srcW > 0 && srcH > 0 && dstW > 0 && dstH > 0)) {
        return { x: 0, y: 0, w: 0, h: 0 };
    }
    const scale = Math.min(dstW / srcW, dstH / srcH);
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    return {
        x: Math.floor((dstW - w) / 2),
        y: Math.floor((dstH - h) / 2),
        w: Math.min(w, dstW),
        h: Math.min(h, dstH),
    };
}

// Backing-store size for a CSS box: device pixels, scaled down to fit the limit.
export function canvasBacking(cssW, cssH, dpr, limit = CANVAS_LIMIT) {
    const safeDpr = dpr > 0 ? dpr : 1;
    const targetW = Math.max(1, Math.round(cssW * safeDpr));
    const targetH = Math.max(1, Math.round(cssH * safeDpr));
    const scale = Math.min(1, limit.w / targetW, limit.h / targetH);
    return {
        w: Math.max(1, Math.floor(targetW * scale)),
        h: Math.max(1, Math.floor(targetH * scale)),
    };
}

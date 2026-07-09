// Shader source loader — fetches .glsl files as text
// In production kiosk, these are local files (no CORS issues)

const cache = new Map();

export async function loadShaderSrc(path) {
    if (cache.has(path)) return cache.get(path);

    try {
        const resp = await fetch(path);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${path}`);
        const src = await resp.text();
        cache.set(path, src);
        return src;
    } catch (e) {
        console.error(`Shader load failed: ${path}`, e);
        // Return a passthrough shader as fallback
        return `precision highp float;
varying vec2 v_texCoord;
uniform sampler2D u_image;
void main() {
    gl_FragColor = texture2D(u_image, v_texCoord);
}`;
    }
}

// Cyanotype — classic Prussian blue photographic process emulation
precision highp float;

varying vec2 v_texCoord;

uniform sampler2D u_image;
uniform sampler2D u_luminance;
uniform vec2 u_resolution;
uniform float u_time;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_vignetteStrength;
uniform float u_grainAmount;
uniform float u_mirror;
uniform vec3 u_toneColor;

// Simple noise for grain
float hash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453123);
}

void main() {
    vec2 uv = v_texCoord;
    if (u_mirror > 0.5) uv.x = 1.0 - uv.x;

    vec4 video = texture2D(u_image, uv);
    float luma = texture2D(u_luminance, uv).r;

    // Exposure
    float e = luma * u_exposure;

    // Contrast S-curve
    float c = u_contrast;
    float curved = e / (e + c * (1.0 - e));

    // Cyanotype tone: map to blue-brown range
    // Classic formula: highlights → deep blue, shadows → warm brown
    float shadow = 1.0 - curved;
    vec3 cyan = u_toneColor;
    vec3 shadowWarm = vec3(0.45, 0.25, 0.08);
    vec3 color = mix(shadowWarm, cyan, curved);

    // Vignette
    vec2 center = uv - 0.5;
    float vignette = 1.0 - dot(center, center) * u_vignetteStrength;
    color *= vignette;

    // Grain
    if (u_grainAmount > 0.0) {
        float grain = hash(uv * u_resolution + floor(u_time * 24.0)) - 0.5;
        color += grain * u_grainAmount * 0.1;
    }

    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}

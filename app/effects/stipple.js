// Stippling effect — density-driven dot pattern
// Lighter areas = fewer dots, darker areas = more dots
// Jittered sampling for organic look

export const name = 'stipple';
export const label = 'Stippling';
export const fragSrc = `
precision highp float;

varying vec2 v_texCoord;

uniform sampler2D u_luminance;
uniform vec2 u_resolution;
uniform float u_time;
uniform float u_dotSize;
uniform float u_density;
uniform vec3 u_inkColor;
uniform vec3 u_paperColor;
uniform float u_mirror;

float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

void main() {
    vec2 uv = v_texCoord;
    if (u_mirror > 0.5) uv.x = 1.0 - uv.x;
    float grid = max(u_dotSize, 1.0);
    vec2 cellPos = floor(uv * u_resolution / grid);
    vec2 cellUV = fract(uv * u_resolution / grid);
    float r = hash(cellPos + floor(u_time * 2.0));
    vec2 jitter = (vec2(r, hash(cellPos + 100.0)) - 0.5) * 0.8;
    vec2 sampleUV = uv + jitter * grid / u_resolution;
    float sampleLuma = texture2D(u_luminance, clamp(sampleUV, 0.0, 1.0)).r;
    float targetRadius = (1.0 - sampleLuma) * u_density * 0.45;
    float distToCenter = length(cellUV - 0.5);
    const float SOFTNESS = 0.08;
    float dot = targetRadius > 0.001
        ? 1.0 - smoothstep(max(targetRadius - SOFTNESS, 0.0), targetRadius + SOFTNESS, distToCenter)
        : 0.0;
    vec3 color = mix(u_paperColor, u_inkColor, dot);
    gl_FragColor = vec4(color, 1.0);
}
`;

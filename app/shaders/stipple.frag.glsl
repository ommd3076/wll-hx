// Stipple: jittered dot cells whose radius follows darkness. Inside the face the cells are finer.
uniform float u_dotSize;
uniform float u_density;
uniform vec3 u_inkColor;
uniform vec3 u_paperColor;

float hashS(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

void main() {
    vec2 uv = sourceUv();
    float w = faceWeight();
    float grid = max(u_dotSize * (1.0 - 0.6 * w), 1.0);
    vec2 px = uv * u_resolution;
    vec2 cellPos = floor(px / grid);
    vec2 cellUV = fract(px / grid);

    float r = hashS(cellPos + floor(u_time * 2.0));
    vec2 jitter = (vec2(r, hashS(cellPos + 100.0)) - 0.5) * 0.8;
    vec2 sampleUV = uv + jitter * grid / u_resolution;
    float sampleLuma = texture2D(u_luminance, clamp(sampleUV, 0.0, 1.0)).r;

    float targetRadius = (1.0 - sampleLuma) * u_density * 0.45;
    float distToCenter = length(cellUV - 0.5);
    const float SOFTNESS = 0.08;
    float dotv = targetRadius > 0.001
        ? 1.0 - smoothstep(max(targetRadius - SOFTNESS, 0.0), targetRadius + SOFTNESS, distToCenter)
        : 0.0;

    gl_FragColor = vec4(mix(u_paperColor, u_inkColor, dotv), 1.0);
}

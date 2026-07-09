// Risograph duotone halftone — two ink layers at offset screen angles
precision highp float;

varying vec2 v_texCoord;

uniform sampler2D u_image;
uniform sampler2D u_luminance;
uniform vec2 u_resolution;
uniform float u_time;
uniform vec3 u_ink1Color;
uniform vec3 u_ink2Color;
uniform vec3 u_paperColor;
uniform float u_dotSize;
uniform float u_angleOffset;
uniform float u_mirror;

// Screen function: returns dot intensity at given angle
float halftone(vec2 uv, float angle, float luma, float frequency) {
    float c = cos(angle);
    float s = sin(angle);
    vec2 rotated = vec2(
        dot(uv, vec2(c, -s)),
        dot(uv, vec2(s, c))
    );
    vec2 grid = rotated * frequency;
    vec2 cell = fract(grid) - 0.5;
    float dotRadius = (1.0 - luma) * 0.7;
    float dist = length(cell);
    return 1.0 - smoothstep(dotRadius - 0.1, dotRadius + 0.1, dist);
}

void main() {
    vec2 uv = v_texCoord;
    if (u_mirror > 0.5) uv.x = 1.0 - uv.x;

    float luma = texture2D(u_luminance, uv).r;
    float freq = 1280.0 / max(u_dotSize, 1.0);

    // Ink 1: 45° screen
    float ink1 = halftone(uv * u_resolution, radians(45.0 + u_angleOffset), luma, freq);

    // Ink 2: 75° screen (offset by 30° from ink1)
    float ink2 = halftone(uv * u_resolution, radians(75.0 + u_angleOffset), luma, freq);

    // Mix: paper where both absent, ink1 overlays ink2
    vec3 color = u_paperColor;
    color = mix(color, u_ink1Color, ink1);
    color = mix(color, u_ink2Color, ink2 * (1.0 - ink1));

    gl_FragColor = vec4(color, 1.0);
}

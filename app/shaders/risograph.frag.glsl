// Risograph: two halftone screens at 45 and 75 degrees, the second under the first.
// Inside the face the screens are finer.
uniform vec3 u_ink1Color;
uniform vec3 u_ink2Color;
uniform vec3 u_paperColor;
uniform float u_dotSize;
uniform float u_angleOffset;

float halftone(vec2 p, float angle, float luma, float frequency) {
    float c = cos(angle);
    float s = sin(angle);
    vec2 rotated = vec2(dot(p, vec2(c, -s)), dot(p, vec2(s, c)));
    vec2 cell = fract(rotated * frequency) - 0.5;
    float dotRadius = (1.0 - luma) * 0.7;
    return 1.0 - smoothstep(dotRadius - 0.1, dotRadius + 0.1, length(cell));
}

void main() {
    vec2 uv = sourceUv();
    float w = faceWeight();
    float luma = texture2D(u_luminance, uv).r;
    float grid = max(u_dotSize * (1.0 - 0.6 * w), 1.0);
    float freq = 1280.0 / grid;
    float ink1 = halftone(uv * u_resolution, radians(45.0 + u_angleOffset), luma, freq);
    float ink2 = halftone(uv * u_resolution, radians(75.0 + u_angleOffset), luma, freq);

    vec3 color = u_paperColor;
    color = mix(color, u_ink1Color, ink1);
    color = mix(color, u_ink2Color, ink2 * (1.0 - ink1));
    gl_FragColor = vec4(color, 1.0);
}

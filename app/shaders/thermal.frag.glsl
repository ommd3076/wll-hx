// Thermal: luma through exposure and contrast, then a five-stop heat ramp.
uniform float u_exposure;
uniform float u_contrast;
uniform float u_shift;

vec3 heat(float t) {
    vec3 green = vec3(0.10, 0.95, 0.20);
    vec3 yellow = vec3(1.00, 0.95, 0.10);
    vec3 orange = vec3(1.00, 0.50, 0.05);
    vec3 red = vec3(0.95, 0.10, 0.10);
    vec3 magenta = vec3(0.95, 0.10, 0.90);
    if (t < 0.25) return mix(green, yellow, t / 0.25);
    if (t < 0.5) return mix(yellow, orange, (t - 0.25) / 0.25);
    if (t < 0.75) return mix(orange, red, (t - 0.5) / 0.25);
    return mix(red, magenta, clamp((t - 0.75) / 0.25, 0.0, 1.0));
}

void main() {
    vec2 uv = sourceUv();
    float luma = texture2D(u_luminance, uv).r;
    float v = clamp((luma * u_exposure - 0.5) * (1.0 + u_contrast) + 0.5 + u_shift, 0.0, 1.0);
    gl_FragColor = vec4(heat(v), 1.0);
}

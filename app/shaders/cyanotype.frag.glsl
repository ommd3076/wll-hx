// Cyanotype: S-curved luminance mapped from warm shadow to blue highlight, with vignette
// and grain. Inside the face a second, finer grain octave is added.
uniform float u_exposure;
uniform float u_contrast;
uniform float u_vignetteStrength;
uniform float u_grainAmount;
uniform vec3 u_toneColor;

void main() {
    vec2 uv = sourceUv();
    float w = faceWeight();
    float luma = texture2D(u_luminance, uv).r;

    float e = luma * u_exposure;
    float curved = e / (e + u_contrast * (1.0 - e) + 0.00001);
    vec3 shadowWarm = vec3(0.45, 0.25, 0.08);
    vec3 color = mix(shadowWarm, u_toneColor, curved);

    vec2 center = uv - 0.5;
    float vignette = 1.0 - dot(center, center) * u_vignetteStrength;
    color *= vignette;

    if (u_grainAmount > 0.0) {
        vec2 p = uv * u_resolution + floor(u_time * 24.0);
        float grain = hash12(p) - 0.5;
        grain += w * (hash12(p * 2.0 + 17.0) - 0.5);
        color += grain * u_grainAmount * 0.1;
    }

    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}

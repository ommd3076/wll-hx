// Thermal: brightness mapped to a heat-map ramp (green, yellow, orange, red, magenta).
export default {
    name: 'thermal',
    label: 'Thermal',
    fragment: 'thermal.frag.glsl',
    controls: [
        { key: 'exposure', label: 'Exposure' },
        { key: 'contrast', label: 'Contrast' },
    ],
    // mod is 0 to 1 (audio reactivity times level). It shifts the ramp a little.
    uniforms(s, mod) {
        return {
            u_exposure: s.exposure,
            u_contrast: s.contrast,
            u_shift: 0.15 * mod,
        };
    },
};

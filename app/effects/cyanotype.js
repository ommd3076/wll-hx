// Cyanotype: Prussian-blue tone map with vignette and grain. Audio drives the exposure.
export default {
    name: 'cyanotype',
    label: 'Cyanotype',
    fragment: 'cyanotype.frag.glsl',
    controls: [
        { key: 'exposure', label: 'Exposure' },
        { key: 'contrast', label: 'Contrast' },
        { key: 'vignetteStrength', label: 'Vignette' },
        { key: 'grainAmount', label: 'Grain' },
        { key: 'toneColor', label: 'Tone colour' },
    ],
    uniforms(s, mod) {
        return {
            u_exposure: s.exposure * (1 + mod),
            u_contrast: s.contrast,
            u_vignetteStrength: s.vignetteStrength,
            u_grainAmount: s.grainAmount,
            u_toneColor: s.toneColor,
        };
    },
};

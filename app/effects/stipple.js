// Stippling: density-driven dots on paper. Audio drives the dot size.
export default {
    name: 'stipple',
    label: 'Stippling',
    fragment: 'stipple.frag.glsl',
    controls: [
        { key: 'dotSize', label: 'Dot size' },
        { key: 'density', label: 'Density' },
        { key: 'inkColor', label: 'Ink colour' },
        { key: 'paperColor', label: 'Paper colour' },
    ],
    // mod is 0 to 1 (audio reactivity times level). 0 leaves the picture unchanged.
    uniforms(s, mod) {
        return {
            u_dotSize: s.dotSize + 12 * mod,
            u_density: s.density,
            u_inkColor: s.inkColor,
            u_paperColor: s.paperColor,
        };
    },
};

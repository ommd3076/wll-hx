// Risograph: two halftone screens in two inks. Audio drives the screen angle.
export default {
    name: 'risograph',
    label: 'Risograph',
    fragment: 'risograph.frag.glsl',
    controls: [
        { key: 'dotSize', label: 'Screen size' },
        { key: 'angleOffset', label: 'Angle offset' },
        { key: 'ink1Color', label: 'First ink' },
        { key: 'ink2Color', label: 'Second ink' },
        { key: 'paperColor', label: 'Paper colour' },
    ],
    uniforms(s, mod) {
        return {
            u_dotSize: s.dotSize,
            u_angleOffset: s.angleOffset + 45 * mod,
            u_ink1Color: s.ink1Color,
            u_ink2Color: s.ink2Color,
            u_paperColor: s.paperColor,
        };
    },
};

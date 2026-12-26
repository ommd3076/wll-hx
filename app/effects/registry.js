// Effect registry. Adding an effect: one module in this folder, one .glsl file in shaders/,
// and one line in EFFECT_MODULES below.

const EFFECT_MODULES = [
    './stipple.js',
    './risograph.js',
    './cyanotype.js',
    './thermal.js',
];

const KEYS_OK = /^[a-zA-Z][a-zA-Z0-9]*$/;

// Returns a problem description, or null when the module is valid.
export function effectProblem(effect) {
    if (!effect || typeof effect !== 'object') return 'not an object';
    if (typeof effect.name !== 'string' || !KEYS_OK.test(effect.name)) return 'bad name';
    if (typeof effect.label !== 'string' || effect.label.length === 0) return 'no label';
    if (typeof effect.fragment !== 'string' || !/^[a-z]+\.frag\.glsl$/.test(effect.fragment)) {
        return 'bad fragment file name';
    }
    if (!Array.isArray(effect.controls) || effect.controls.length === 0) return 'no controls';
    for (const c of effect.controls) {
        if (!c || !KEYS_OK.test(c.key || '') || typeof c.label !== 'string') return 'bad control';
    }
    if (typeof effect.uniforms !== 'function') return 'no uniforms function';
    return null;
}

export async function loadEffects() {
    const modules = await Promise.all(EFFECT_MODULES.map((path) => import(path)));
    const effects = [];
    const names = new Set();
    for (const mod of modules) {
        const effect = mod.default;
        const problem = effectProblem(effect);
        if (problem) throw new Error(`effect module is invalid: ${problem}`);
        if (names.has(effect.name)) throw new Error(`duplicate effect name: ${effect.name}`);
        names.add(effect.name);
        effects.push(effect);
    }
    return effects;
}

export { EFFECT_MODULES };

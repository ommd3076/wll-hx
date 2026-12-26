// Loads the shader text from /app/shaders/. One source per shader: the .glsl files.
// A file that cannot be loaded is an error for its effect, never a passthrough.

const SHARED = ['quad.vert.glsl', 'luma.frag.glsl', 'common.frag.glsl'];

async function fetchText(name) {
    const res = await fetch(`/app/shaders/${name}`, { cache: 'no-store', credentials: 'omit' });
    if (!res.ok) throw new Error(`could not load ${name} (status ${res.status})`);
    return res.text();
}

export async function loadShaderSources(effects) {
    const [vertex, luma, common] = await Promise.all(SHARED.map(fetchText));
    const sources = { vertex, luma, common, effects: new Map(), errors: new Map() };
    const results = await Promise.all(
        effects.map(async (effect) => {
            try {
                return { name: effect.name, text: await fetchText(effect.fragment) };
            } catch (err) {
                return { name: effect.name, error: err.message };
            }
        }),
    );
    for (const r of results) {
        if (r.error) sources.errors.set(r.name, r.error);
        else sources.effects.set(r.name, r.text);
    }
    return sources;
}

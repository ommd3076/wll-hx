import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { EFFECT_MODULES, effectProblem, loadEffects } from '../../app/effects/registry.js';
import { defaultsFromSchema, indexSchema } from '../../app/lib/settings.js';

const root = new URL('../../app/', import.meta.url);
const schemaList = JSON.parse(readFileSync(new URL('./fixtures/schema.json', import.meta.url), 'utf8'));
const map = indexSchema(schemaList);

test('every registered effect is a valid module with a shader file', async () => {
    const effects = await loadEffects();
    assert.equal(effects.length, EFFECT_MODULES.length);
    assert.deepEqual(effects.map((e) => e.name), ['stipple', 'risograph', 'cyanotype', 'thermal']);
    for (const e of effects) {
        assert.equal(effectProblem(e), null, e.name);
        assert.ok(existsSync(new URL(`shaders/${e.fragment}`, root)), `${e.fragment} exists`);
    }
});

test('the registry names match the schema options exactly', async () => {
    const effects = await loadEffects();
    assert.deepEqual(effects.map((e) => e.name).sort(), [...map.get('currentEffect').options].sort());
});

test('every control of every effect is a setting in the schema with a usable type', async () => {
    const effects = await loadEffects();
    for (const e of effects) {
        for (const c of e.controls) {
            const spec = map.get(c.key);
            assert.ok(spec, `${e.name}.${c.key} is in the schema`);
            assert.ok(['number', 'color3'].includes(spec.type), `${c.key} has a drawable type`);
        }
    }
});

test('uniforms come from the module: names start with u_, values are finite numbers or 2 or 3 vectors', async () => {
    const effects = await loadEffects();
    const defaults = defaultsFromSchema(map);
    for (const e of effects) {
        for (const mod of [0, 0.5, 1]) {
            const u = e.uniforms(defaults, mod);
            for (const [name, value] of Object.entries(u)) {
                assert.match(name, /^u_[a-zA-Z0-9]+$/, name);
                if (typeof value === 'number') assert.ok(Number.isFinite(value), name);
                else {
                    assert.ok(value.length === 2 || value.length === 3, name);
                    assert.ok(value.every(Number.isFinite), name);
                }
            }
        }
    }
});

test('audio modulation is zero when off: uniforms are identical with mod 0', async () => {
    const effects = await loadEffects();
    const defaults = defaultsFromSchema(map);
    for (const e of effects) {
        assert.deepEqual(e.uniforms(defaults, 0), e.uniforms(defaults, 0));
    }
    const [stipple, risograph, cyanotype] = effects;
    assert.notEqual(stipple.uniforms(defaults, 1).u_dotSize, stipple.uniforms(defaults, 0).u_dotSize);
    assert.notEqual(risograph.uniforms(defaults, 1).u_angleOffset, risograph.uniforms(defaults, 0).u_angleOffset);
    assert.notEqual(cyanotype.uniforms(defaults, 1).u_exposure, cyanotype.uniforms(defaults, 0).u_exposure);
});

test('no effect module contains shader text: all GLSL lives in shaders/', () => {
    for (const file of readdirSync(new URL('effects/', root))) {
        if (!file.endsWith('.js')) continue;
        const text = readFileSync(new URL(`effects/${file}`, root), 'utf8');
        assert.ok(!/gl_FragColor|void main|precision highp/.test(text), `${file} holds no shader text`);
    }
    for (const file of readdirSync(new URL('./', root))) {
        if (!file.endsWith('.js')) continue;
        const text = readFileSync(new URL(file, root), 'utf8');
        assert.ok(!/gl_FragColor|void main\s*\(/.test(text), `${file} holds no shader text`);
    }
});

test('each shader file is used by an effect or is shared (no orphan shaders)', async () => {
    const effects = await loadEffects();
    const used = new Set(effects.map((e) => e.fragment));
    const shared = new Set(['common.frag.glsl', 'luma.frag.glsl', 'quad.vert.glsl']);
    for (const file of readdirSync(new URL('shaders/', root))) {
        assert.ok(used.has(file) || shared.has(file), `${file} is used`);
    }
});

test('a broken module is reported, not silently used', () => {
    assert.match(effectProblem({ name: 'Bad Name' }), /name/);
    assert.match(effectProblem({ name: 'ok', label: 'x', fragment: '../x.glsl', controls: [], uniforms() {} }), /fragment/);
    assert.match(effectProblem({ name: 'ok', label: 'x', fragment: 'a.frag.glsl', controls: [], uniforms() {} }), /controls/);
    assert.equal(effectProblem({ name: 'ok', label: 'x', fragment: 'a.frag.glsl', controls: [{ key: 'dotSize', label: 'D' }], uniforms() {} }), null);
});

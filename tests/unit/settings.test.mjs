import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkValue, defaultsFromSchema, indexSchema, mergePatch, SettingsError } from '../../app/lib/settings.js';

const schemaList = JSON.parse(readFileSync(new URL('./fixtures/schema.json', import.meta.url), 'utf8'));
const map = indexSchema(schemaList);

test('the schema fixture has every key the page uses', () => {
    assert.equal(map.size, 23);
    assert.equal(map.get('currentEffect').type, 'enum');
    assert.deepEqual(map.get('currentEffect').options, ['stipple', 'risograph', 'cyanotype', 'thermal']);
});

test('defaults from the schema match the server defaults', () => {
    const d = defaultsFromSchema(map);
    assert.equal(d.cameraDeviceId, null);
    assert.equal(d.mirror, true);
    assert.equal(d.faceDetail, 0.5);
    assert.deepEqual(d.inkColor, [0, 0, 0]);
    assert.equal(d.currentEffect, 'stipple');
});

test('numbers must be finite and inside the range; booleans are not numbers', () => {
    const dot = map.get('dotSize');
    assert.equal(checkValue(dot, 24), 24);
    assert.throws(() => checkValue(dot, 25), SettingsError);
    assert.throws(() => checkValue(dot, 1), SettingsError);
    assert.throws(() => checkValue(dot, NaN), SettingsError);
    assert.throws(() => checkValue(dot, Infinity), SettingsError);
    assert.throws(() => checkValue(dot, '4'), SettingsError);
    assert.throws(() => checkValue(dot, true), SettingsError);
});

test('booleans must be booleans', () => {
    assert.equal(checkValue(map.get('mirror'), false), false);
    assert.throws(() => checkValue(map.get('mirror'), 1), SettingsError);
    assert.throws(() => checkValue(map.get('mirror'), 'true'), SettingsError);
});

test('the effect must be one of the schema options', () => {
    assert.equal(checkValue(map.get('currentEffect'), 'cyanotype'), 'cyanotype');
    assert.throws(() => checkValue(map.get('currentEffect'), 'sepia'), SettingsError);
    assert.throws(() => checkValue(map.get('currentEffect'), 3), SettingsError);
});

test('the camera id is null or a short string', () => {
    assert.equal(checkValue(map.get('cameraDeviceId'), null), null);
    assert.equal(checkValue(map.get('cameraDeviceId'), 'abc'), 'abc');
    assert.throws(() => checkValue(map.get('cameraDeviceId'), 'x'.repeat(257)), SettingsError);
    assert.throws(() => checkValue(map.get('cameraDeviceId'), 5), SettingsError);
});

test('colours are three numbers from 0 to 1', () => {
    assert.deepEqual(checkValue(map.get('toneColor'), [0.2, 0.4, 0.7]), [0.2, 0.4, 0.7]);
    assert.throws(() => checkValue(map.get('toneColor'), [0.2, 0.4]), SettingsError);
    assert.throws(() => checkValue(map.get('toneColor'), [0.2, 0.4, 1.2]), SettingsError);
    assert.throws(() => checkValue(map.get('toneColor'), [0.2, 0.4, NaN]), SettingsError);
    assert.throws(() => checkValue(map.get('toneColor'), '0.2,0.4,0.7'), SettingsError);
});

test('a patch changes only the keys that differ and reports them', () => {
    const base = defaultsFromSchema(map);
    const out = mergePatch(map, base, { dotSize: 8, mirror: true });
    assert.deepEqual(out.changed, ['dotSize']);
    assert.equal(out.settings.dotSize, 8);
    assert.equal(base.dotSize, 4, 'the input is not changed');
});

test('a patch with an unknown key, or a bad value, changes nothing', () => {
    const base = defaultsFromSchema(map);
    assert.throws(() => mergePatch(map, base, { dotSize: 8, secret: 1 }), SettingsError);
    assert.throws(() => mergePatch(map, base, { dotSize: 99 }), SettingsError);
    assert.throws(() => mergePatch(map, base, []), SettingsError);
});

test('an unknown schema shape is refused', () => {
    assert.throws(() => indexSchema({}), SettingsError);
    assert.throws(() => indexSchema([{ key: 'a' }]), SettingsError);
});

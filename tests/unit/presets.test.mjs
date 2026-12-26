import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPresetName, PRESET_NAME_MAX } from '../../app/lib/presets.js';

test('preset names are trimmed and keep letters, digits, spaces, dashes and underscores', () => {
    assert.equal(cleanPresetName('  Night print_2 '), 'Night print_2');
    assert.equal(cleanPresetName('a-b c'), 'a-b c');
    assert.equal(cleanPresetName('Éclair'), null, 'ASCII only, as the server');
});

test('empty, too long and symbol names are refused', () => {
    assert.equal(cleanPresetName('   '), null);
    assert.equal(cleanPresetName('x'.repeat(PRESET_NAME_MAX + 1)), null);
    assert.equal(cleanPresetName('x'.repeat(PRESET_NAME_MAX)), 'x'.repeat(PRESET_NAME_MAX));
    assert.equal(cleanPresetName('<b>bold</b>'), null);
    assert.equal(cleanPresetName('a/b'), null);
    assert.equal(cleanPresetName(42), null);
});

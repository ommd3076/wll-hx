// Settings: checks against the schema the server sends, and merges of patches.
// The schema is the only source of keys, types and limits. Same rules as server/schema.py.

export const DEVICE_ID_MAX = 256;

export class SettingsError extends Error {}

export function indexSchema(schema) {
    if (!Array.isArray(schema)) throw new SettingsError('schema must be a list');
    const map = new Map();
    for (const item of schema) {
        if (!item || typeof item.key !== 'string' || typeof item.type !== 'string') {
            throw new SettingsError('schema item has no key or type');
        }
        map.set(item.key, item);
    }
    return map;
}

export function defaultsFromSchema(map) {
    const out = {};
    for (const [key, spec] of map) {
        out[key] = Array.isArray(spec.default) ? [...spec.default] : spec.default;
    }
    return out;
}

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

// Returns a normalised copy of value, or throws SettingsError with a short reason.
export function checkValue(spec, value) {
    const key = spec.key;
    switch (spec.type) {
        case 'bool':
            if (typeof value !== 'boolean') throw new SettingsError(`${key} must be true or false`);
            return value;
        case 'number':
            if (!isFiniteNumber(value)) throw new SettingsError(`${key} must be a number`);
            if (value < spec.min || value > spec.max) {
                throw new SettingsError(`${key} must be between ${spec.min} and ${spec.max}`);
            }
            return value;
        case 'enum':
            if (typeof value !== 'string' || !(spec.options || []).includes(value)) {
                throw new SettingsError(`${key} is not a known choice`);
            }
            return value;
        case 'device':
            if (value === null) return null;
            if (typeof value === 'string' && value.length <= DEVICE_ID_MAX) return value;
            throw new SettingsError(`${key} must be null or a short text`);
        case 'color3':
            if (!Array.isArray(value) || value.length !== 3) {
                throw new SettingsError(`${key} must be three numbers`);
            }
            for (const v of value) {
                if (!isFiniteNumber(v) || v < 0 || v > 1) {
                    throw new SettingsError(`${key} values must be between 0 and 1`);
                }
            }
            return [...value];
        default:
            throw new SettingsError(`${key} has an unknown type`);
    }
}

// Applies a patch. Returns { settings, changed } where changed lists the keys that differ.
export function mergePatch(map, settings, patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new SettingsError('patch must be an object');
    }
    const next = { ...settings };
    const changed = [];
    for (const key of Object.keys(patch)) {
        const spec = map.get(key);
        if (!spec) throw new SettingsError(`unknown setting: ${key}`);
        const value = checkValue(spec, patch[key]);
        if (!sameValue(next[key], value)) {
            next[key] = value;
            changed.push(key);
        }
    }
    return { settings: next, changed };
}

export function sameValue(a, b) {
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((v, i) => v === b[i]);
    }
    return a === b;
}

export function sameSettings(a, b, keys) {
    return keys.every((k) => sameValue(a[k], b[k]));
}

// Keys whose values differ between two settings objects.
export function changedKeys(before, after) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].filter((k) => !sameValue(before[k], after[k]));
}

// Preset names: 1 to 40 letters, digits, spaces, dashes and underscores, trimmed.
// Same rule as server/store.py (ASCII letters only).
export const PRESET_NAME_MAX = 40;
const NAME_PATTERN = /^[A-Za-z0-9 _-]+$/;

export function cleanPresetName(raw) {
    if (typeof raw !== 'string') return null;
    const name = raw.trim();
    if (name.length === 0 || name.length > PRESET_NAME_MAX) return null;
    return NAME_PATTERN.test(name) ? name : null;
}

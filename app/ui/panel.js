// Settings panel: a dark side panel with grouped cards. Every control is made from the settings
// schema, so a new setting appears here by its type; GROUP_OF says which card it goes in.
// Built with DOM calls only, no markup from data. Focus moves into the panel on open, stays
// inside while it is open (Tab), and returns to the control that opened it on Escape or Close.

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary';

// Where each setting goes, and its order inside that card. Unlisted settings go to More.
const PLACE = {
    currentEffect: ['effect', 1],
    effectArea: ['effect', 2],
    handLines: ['hands', 1],
    faceTracking: ['face', 1],
    showMesh: ['face', 2],
    faceDetail: ['face', 3],
    audioReactive: ['sound', 1],
    audioReactivity: ['sound', 2],
    cameraDeviceId: ['camera', 1],
    mirror: ['camera', 2],
    showHud: ['more', 1],
};

// Plain words for settings that have no label of their own.
const LABELS = {
    currentEffect: 'Print effect',
    effectArea: 'Effect area',
    handLines: 'Draw lines between hands',
    faceTracking: 'Track faces',
    showMesh: 'Show the face mesh (M)',
    faceDetail: 'Finer grain around the face',
    audioReactive: 'React to sound from the microphone',
    audioReactivity: 'Reaction strength',
    cameraDeviceId: 'Camera',
    mirror: 'Mirror the picture',
    showHud: 'Show the readout (H)',
};

const OPTION_LABELS = {
    effectArea: { window: 'Window', full: 'Whole picture' },
};

const AREA_HELP = 'Window: the effect shows only inside the frame your two hands make. Whole picture: the effect fills the picture.';

function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
        if (k === 'className') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k.startsWith('data-')) node.setAttribute(k, v);
        else node[k] = v;
    }
    for (const child of children) node.append(child);
    return node;
}

// "handLines" -> "Hand lines": a readable label for a setting nobody has named yet.
function humanize(key) {
    const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

export function hexFromRgb(rgb) {
    return `#${rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;
}

export function rgbFromHex(hex) {
    const n = Number.parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((v) => Math.round(v * 100) / 100);
}

function formatNumber(value, step) {
    return step >= 1 ? String(Math.round(value)) : value.toFixed(2);
}

export function mountPanel({ root, schema, effects, actions }) {
    const body = root.querySelector('#panel-body');
    const controls = new Map();
    const effectByName = new Map(effects.map((e) => [e.name, e]));
    const effectKeys = new Set(effects.flatMap((e) => e.controls.map((c) => c.key)));
    let opener = null;
    let effectSection = null;
    let presetList = null;
    let presetMessage = null;
    let statusList = null;
    let deviceSelect = null;
    let settingsSnapshot = null;
    let confirmingDelete = null;
    const sections = {};

    function group(id, title, { details = false } = {}) {
        const heading = el('h2', { id: `g-${id}`, className: 'group-title', text: title });
        const section = details
            ? el('details', { className: 'group more', id: `g-${id}-panel` }, [el('summary', { className: 'more-summary', text: title })])
            : el('section', { className: 'group', id: `g-${id}-panel` }, [heading]);
        if (!details) section.setAttribute('aria-labelledby', heading.id);
        body.append(section);
        sections[id] = section;
        return section;
    }

    function labelFor(key, spec) {
        return LABELS[key] || humanize(key);
    }

    function optionLabel(key, option) {
        if (key === 'currentEffect') {
            const effect = effectByName.get(option);
            return effect ? effect.label : option;
        }
        const map = OPTION_LABELS[key] || {};
        return map[option] || option;
    }

    function switchRow(parent, key, label) {
        const input = el('input', { type: 'checkbox', id: `ctl-${key}`, className: 'switch', role: 'switch' });
        input.addEventListener('change', () => actions.update({ [key]: input.checked }));
        controls.set(key, input);
        parent.append(el('label', { className: 'row switch-row', htmlFor: input.id }, [el('span', { className: 'row-text', text: label }), input]));
    }

    function segmented(parent, key, label, options, help = '') {
        const fieldset = el('fieldset', { className: 'field' });
        fieldset.append(el('legend', { className: 'field-label', text: label }));
        const row = el('div', { className: 'seg' });
        for (const option of options) {
            const input = el('input', {
                type: 'radio',
                name: `seg-${key}`,
                value: option,
                id: `ctl-${key}-${option}`,
                className: 'seg-input',
            });
            input.addEventListener('change', () => {
                if (input.checked) actions.update({ [key]: option });
            });
            controls.set(`${key}-${option}`, input);
            row.append(el('label', { className: 'seg-option' }, [input, el('span', { text: optionLabel(key, option) })]));
        }
        fieldset.append(row);
        if (help) fieldset.append(el('p', { className: 'help', text: help }));
        parent.append(fieldset);
    }

    function range(parent, key, label) {
        const spec = schema.get(key);
        const input = el('input', {
            type: 'range',
            id: `ctl-${key}`,
            min: String(spec.min),
            max: String(spec.max),
            step: String(spec.step),
        });
        const output = el('output', { htmlFor: input.id });
        input.addEventListener('input', () => {
            const value = Number(input.value);
            output.textContent = formatNumber(value, spec.step);
            actions.update({ [key]: value });
        });
        controls.set(key, { input, output, spec });
        parent.append(
            el('div', { className: 'row slider' }, [
                el('label', { htmlFor: input.id, className: 'row-text', text: label }),
                el('div', { className: 'slider-line' }, [input, output]),
            ]),
        );
    }

    function colour(parent, key, label) {
        const input = el('input', { type: 'color', id: `ctl-${key}` });
        input.addEventListener('input', () => actions.update({ [key]: rgbFromHex(input.value) }));
        controls.set(key, input);
        parent.append(el('div', { className: 'row colour' }, [el('label', { htmlFor: input.id, className: 'row-text', text: label }), input]));
    }

    function deviceRow(parent, label) {
        deviceSelect = el('select', { id: 'ctl-cameraDeviceId' });
        deviceSelect.addEventListener('change', () => {
            actions.update({ cameraDeviceId: deviceSelect.value === '' ? null : deviceSelect.value });
        });
        controls.set('cameraDeviceId', deviceSelect);
        parent.append(el('div', { className: 'row' }, [el('label', { htmlFor: deviceSelect.id, className: 'row-text', text: label }), deviceSelect]));
    }

    // One control for a schema setting, chosen by its type.
    function addSetting(parent, key) {
        const spec = schema.get(key);
        if (!spec) return;
        const label = labelFor(key, spec);
        if (key === 'cameraDeviceId') {
            deviceRow(parent, label);
        } else if (key === 'currentEffect') {
            segmented(parent, key, label, spec.options);
        } else if (key === 'effectArea') {
            segmented(parent, key, label, spec.options, AREA_HELP);
        } else if (spec.type === 'bool') {
            switchRow(parent, key, label);
        } else if (spec.type === 'number') {
            range(parent, key, label);
        } else if (spec.type === 'enum') {
            segmented(parent, key, label, spec.options);
        } else if (spec.type === 'color3') {
            colour(parent, key, label);
        }
    }

    function buildEffectControls(effectName) {
        effectSection.replaceChildren();
        const effect = effectByName.get(effectName);
        if (!effect) return;
        effectSection.append(el('h3', { className: 'subhead', text: `${effect.label} settings` }));
        for (const c of effect.controls) {
            const spec = schema.get(c.key);
            if (!spec) continue;
            if (spec.type === 'number') range(effectSection, c.key, c.label);
            else if (spec.type === 'color3') colour(effectSection, c.key, c.label);
        }
    }

    function buildPresets() {
        const section = group('presets', 'Presets');
        presetList = el('ul', { className: 'preset-list' });
        const nameInput = el('input', { type: 'text', id: 'preset-name', maxLength: 40, autocomplete: 'off' });
        presetMessage = el('p', { className: 'message', role: 'status' });
        const saveBtn = el('button', { type: 'button', className: 'button', text: 'Save current settings as preset' });
        saveBtn.addEventListener('click', () => actions.savePreset(nameInput.value, presetMessage));
        section.append(
            presetList,
            el('div', { className: 'row' }, [el('label', { htmlFor: nameInput.id, className: 'row-text', text: 'Preset name' }), nameInput]),
            saveBtn,
            presetMessage,
        );
    }

    function buildMore() {
        const section = group('more', 'More', { details: true });
        effectSection = el('div', { className: 'effect-controls' });
        section.append(effectSection);
        const display = el('div', { className: 'display-controls' });
        display.append(el('h3', { className: 'subhead', text: 'Display' }));
        section.append(display);
        // Settings with no card of their own (not used by an effect) are listed here.
        for (const key of schema.keys()) {
            if (PLACE[key] && PLACE[key][0] === 'more') addSetting(display, key);
            else if (!PLACE[key] && !effectKeys.has(key) && key !== 'cameraDeviceId') addSetting(display, key);
        }
        section.append(el('h3', { className: 'subhead', text: 'Status' }));
        statusList = el('ul', { className: 'status-list' });
        section.append(statusList);
    }

    function placedKeys(card) {
        return [...schema.keys()]
            .filter((key) => PLACE[key] && PLACE[key][0] === card)
            .sort((a, b) => PLACE[a][1] - PLACE[b][1]);
    }

    function build() {
        body.replaceChildren();
        controls.clear();
        for (const key of Object.keys(sections)) delete sections[key];
        const effect = group('effect', 'Effect');
        const hands = group('hands', 'Hands');
        const face = group('face', 'Face');
        const sound = group('sound', 'Sound');
        buildPresets();
        const camera = group('camera', 'Camera');
        const cards = { effect, hands, face, sound, camera };
        for (const card of Object.keys(cards)) {
            for (const key of placedKeys(card)) addSetting(cards[card], key);
        }
        buildMore();
    }

    function setInput(key, value) {
        const node = controls.get(key);
        if (!node) return;
        if (node instanceof HTMLInputElement && node.type === 'checkbox') {
            if (node.checked !== value) node.checked = value;
        } else if (node instanceof HTMLInputElement && node.type === 'radio') {
            node.checked = value;
        } else if (node instanceof HTMLInputElement && node.type === 'color') {
            const hex = hexFromRgb(value);
            if (node.value !== hex) node.value = hex;
        } else if (node.input) {
            const v = String(value);
            if (node.input.value !== v) node.input.value = v;
            node.output.textContent = formatNumber(value, node.spec.step);
        } else if (node instanceof HTMLSelectElement) {
            const v = value === null ? '' : value;
            if (node.value !== v) node.value = v;
        }
    }

    function syncValues(settings) {
        for (const [key, spec] of schema) {
            if (spec.type === 'enum') {
                for (const option of spec.options) setInput(`${key}-${option}`, settings[key] === option);
            } else {
                setInput(key, settings[key]);
            }
        }
    }

    function renderEffectControls(settings) {
        if (effectSection.dataset.effect === settings.currentEffect) return;
        effectSection.dataset.effect = settings.currentEffect;
        buildEffectControls(settings.currentEffect);
        for (const e of effects) {
            for (const c of e.controls) {
                if (controls.has(c.key)) setInput(c.key, settings[c.key]);
            }
        }
    }

    function renderPresets(presets) {
        presetList.replaceChildren();
        if (presets.length === 0) {
            presetList.append(el('li', { className: 'empty', text: 'No presets saved yet.' }));
            return;
        }
        for (const preset of presets) {
            const li = el('li', { className: 'preset' });
            if (confirmingDelete === preset.name) {
                li.append(el('span', { className: 'preset-name', text: `Delete preset ${preset.name}?` }));
                const yes = el('button', { type: 'button', className: 'button danger', text: 'Delete' });
                yes.addEventListener('click', () => {
                    confirmingDelete = null;
                    actions.deletePreset(preset.name, preset.revision, presetMessage);
                });
                const keep = el('button', { type: 'button', className: 'button', text: 'Keep' });
                keep.addEventListener('click', () => {
                    confirmingDelete = null;
                    renderPresets(presets);
                    keep.blur();
                    const again = presetList.querySelector('[data-name]');
                    if (again) again.focus();
                });
                li.append(yes, keep);
            } else {
                li.append(el('span', { className: 'preset-name', text: preset.name }));
                const apply = el('button', { type: 'button', className: 'button', text: `Apply ${preset.name}`, 'data-name': preset.name });
                apply.setAttribute('aria-label', `Apply preset ${preset.name}`);
                apply.addEventListener('click', () => actions.applyPreset(preset.name, presetMessage));
                const del = el('button', { type: 'button', className: 'button', text: `Delete ${preset.name}` });
                del.setAttribute('aria-label', `Delete preset ${preset.name}`);
                del.addEventListener('click', () => {
                    confirmingDelete = preset.name;
                    renderPresets(presets);
                    const yes = presetList.querySelector('.danger');
                    if (yes) yes.focus();
                });
                li.append(apply, del);
            }
            presetList.append(li);
        }
    }

    function renderStatus(lines) {
        statusList.replaceChildren(...lines.map((line) => el('li', { text: line })));
    }

    function renderDevices(devices) {
        const current = deviceSelect.value;
        const options = [el('option', { value: '', text: 'Any camera' })];
        devices.forEach((d, i) => {
            options.push(el('option', { value: d.deviceId, text: d.label || `Camera ${i + 1}` }));
        });
        deviceSelect.replaceChildren(...options);
        deviceSelect.value = current;
    }

    build();

    function focusables() {
        return [...root.querySelectorAll(FOCUSABLE)].filter((n) => !n.hidden && n.offsetParent !== null);
    }

    return {
        build,
        sync(settings) {
            settingsSnapshot = settings;
            syncValues(settings);
            renderEffectControls(settings);
        },
        renderPresets,
        renderStatus,
        renderDevices,
        isOpen() {
            return !root.hidden;
        },
        open(from) {
            opener = from || document.activeElement;
            root.hidden = false;
            const first = root.querySelector('#panel-title');
            if (first) first.focus();
        },
        close() {
            if (root.hidden) return;
            root.hidden = true;
            if (opener && typeof opener.focus === 'function') opener.focus();
            opener = null;
        },
        // Keeps Tab inside the open dialog.
        trapTab(event) {
            if (event.key !== 'Tab' || root.hidden) return false;
            const items = focusables();
            if (items.length === 0) return false;
            const first = items[0];
            const last = items[items.length - 1];
            if (event.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) {
                event.preventDefault();
                last.focus();
                return true;
            }
            if (!event.shiftKey && (document.activeElement === last || !root.contains(document.activeElement))) {
                event.preventDefault();
                first.focus();
                return true;
            }
            return false;
        },
        get settingsSnapshot() {
            return settingsSnapshot;
        },
    };
}

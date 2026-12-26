// Settings panel: a dialog with real labels. Built with DOM calls only, no markup from data.
// Focus moves into the panel on open, stays inside while it is open (Tab), and returns to the
// control that opened it on Escape or Close.

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])';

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
    let opener = null;
    let effectSection = null;
    let presetList = null;
    let presetMessage = null;
    let statusList = null;
    let deviceSelect = null;
    let settingsSnapshot = null;
    let confirmingDelete = null;
    const effectByName = new Map(effects.map((e) => [e.name, e]));

    function group(title) {
        const section = el('section', { className: 'group' });
        section.append(el('h2', { text: title }));
        body.append(section);
        return section;
    }

    function checkbox(parent, key, label) {
        const input = el('input', { type: 'checkbox', id: `ctl-${key}` });
        input.addEventListener('change', () => actions.update({ [key]: input.checked }));
        controls.set(key, input);
        parent.append(el('div', { className: 'row check' }, [input, el('label', { htmlFor: input.id, text: label })]));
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
                el('label', { htmlFor: input.id, text: label }),
                el('div', { className: 'slider-line' }, [input, output]),
            ]),
        );
    }

    function colour(parent, key, label) {
        const input = el('input', { type: 'color', id: `ctl-${key}` });
        input.addEventListener('input', () => actions.update({ [key]: rgbFromHex(input.value) }));
        controls.set(key, input);
        parent.append(el('div', { className: 'row colour' }, [el('label', { htmlFor: input.id, text: label }), input]));
    }

    function buildCamera() {
        const section = group('Camera');
        deviceSelect = el('select', { id: 'ctl-cameraDeviceId' });
        deviceSelect.addEventListener('change', () => {
            actions.update({ cameraDeviceId: deviceSelect.value === '' ? null : deviceSelect.value });
        });
        controls.set('cameraDeviceId', deviceSelect);
        section.append(el('div', { className: 'row' }, [el('label', { htmlFor: deviceSelect.id, text: 'Camera' }), deviceSelect]));
        checkbox(section, 'mirror', 'Mirror the picture');
        checkbox(section, 'faceTracking', 'Track faces');
        range(section, 'faceDetail', 'Finer grain around the face');
    }

    function buildEffect() {
        const section = group('Effect');
        const name = 'currentEffect';
        const fieldset = el('fieldset', { className: 'choices' });
        fieldset.append(el('legend', { text: 'Print effect' }));
        const spec = schema.get(name);
        for (const option of spec.options) {
            const effect = effectByName.get(option);
            const input = el('input', { type: 'radio', name, value: option, id: `ctl-effect-${option}` });
            input.addEventListener('change', () => {
                if (input.checked) actions.update({ currentEffect: option });
            });
            controls.set(`effect-${option}`, input);
            fieldset.append(el('div', { className: 'row check' }, [input, el('label', { htmlFor: input.id, text: effect ? effect.label : option })]));
        }
        section.append(fieldset);
        effectSection = el('div', { className: 'effect-controls' });
        section.append(effectSection);
    }

    function buildEffectControls(effectName) {
        effectSection.replaceChildren();
        const effect = effectByName.get(effectName);
        if (!effect) return;
        effectSection.append(el('h3', { text: `${effect.label} settings` }));
        for (const c of effect.controls) {
            const spec = schema.get(c.key);
            if (!spec) continue;
            if (spec.type === 'number') range(effectSection, c.key, c.label);
            else if (spec.type === 'color3') colour(effectSection, c.key, c.label);
        }
    }

    function buildAudio() {
        const section = group('Sound');
        checkbox(section, 'audioReactive', 'React to sound from the microphone');
        range(section, 'audioReactivity', 'Reaction strength');
    }

    function buildDisplay() {
        const section = group('Display');
        checkbox(section, 'showHud', 'Show the readout (H)');
        checkbox(section, 'showMesh', 'Show the face mesh (M)');
    }

    function buildPresets() {
        const section = group('Presets');
        presetList = el('ul', { className: 'preset-list' });
        section.append(presetList);
        const nameInput = el('input', { type: 'text', id: 'preset-name', maxLength: 40, autocomplete: 'off' });
        presetMessage = el('p', { className: 'message', role: 'status' });
        const saveBtn = el('button', { type: 'button', className: 'button', text: 'Save current settings as preset' });
        saveBtn.addEventListener('click', () => actions.savePreset(nameInput.value, presetMessage));
        section.append(
            el('div', { className: 'row' }, [el('label', { htmlFor: nameInput.id, text: 'Preset name' }), nameInput]),
            saveBtn,
            presetMessage,
        );
    }

    function buildStatus() {
        const section = group('Status');
        statusList = el('ul', { className: 'status-list' });
        section.append(statusList);
    }

    function build() {
        body.replaceChildren();
        controls.clear();
        buildCamera();
        buildEffect();
        buildAudio();
        buildDisplay();
        buildPresets();
        buildStatus();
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
        for (const key of ['mirror', 'faceTracking', 'faceDetail', 'audioReactive', 'audioReactivity', 'showHud', 'showMesh', 'cameraDeviceId']) {
            setInput(key, settings[key]);
        }
        for (const e of effects) {
            for (const c of e.controls) {
                if (controls.has(c.key)) setInput(c.key, settings[c.key]);
            }
        }
        for (const option of schema.get('currentEffect').options) {
            setInput(`effect-${option}`, settings.currentEffect === option);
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
                li.append(el('span', { text: `Delete preset ${preset.name}?` }));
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

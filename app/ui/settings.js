// Settings panel — slide-out control overlay
// Reads/writes via Config object. Keybindings for quick toggles.

export class SettingsPanel {
    constructor(container, config, effects) {
        this.container = container;
        this.config = config;
        this.effects = effects;
        this.open = false;
        this.el = null;

        this._build();
        this._bindKeys();
    }

    _build() {
        this.el = document.createElement('div');
        this.el.id = 'settings-panel';
        this.el.style.cssText = `
            position: absolute;
            top: 0;
            right: 0;
            width: 280px;
            height: 100%;
            background: rgba(10, 10, 20, 0.92);
            color: #ccc;
            font-family: 'SF Mono', 'Courier New', monospace;
            font-size: 12px;
            padding: 16px;
            overflow-y: auto;
            transform: translateX(100%);
            transition: transform 0.2s ease;
            z-index: 200;
            box-sizing: border-box;
        `;
        this.el.style.display = 'none';
        this.container.appendChild(this.el);
    }

    toggle() {
        this.open = !this.open;
        if (this.open) {
            this.el.style.display = 'block';
            this.el.style.transform = 'translateX(0)';
            this._render();
        } else {
            this.el.style.transform = 'translateX(100%)';
            // Let transition finish before hiding
            setTimeout(() => { if (!this.open) this.el.style.display = 'none'; }, 200);
        }
    }

    _bindKeys() {
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.open) {
                this.toggle();
                return;
            }
            if (e.key === 'h' && !e.ctrlKey && !e.metaKey) {
                this.config.set('showHud', !this.config.get('showHud'));
            }
            if (e.key === 'm' && !e.ctrlKey && !e.metaKey) {
                this.config.set('showMesh', !this.config.get('showMesh'));
            }
        });
    }

    _render() {
        if (!this.open) return;
        let html = '<h3 style="margin:0 0 12px 0;color:#fff;">wxll.hx settings</h3>';

        // Effect selector
        const current = this.config.get('currentEffect');
        html += '<label>Effect</label><br>';
        html += '<select id="sel-effect" style="width:100%;margin-bottom:10px;">';
        for (const fx of this.effects.list()) {
            const sel = fx.name === current ? ' selected' : '';
            html += `<option value="${fx.name}"${sel}>${fx.label}</option>`;
        }
        html += '</select>';

        // Common params (depends on current effect)
        html += this._paramSlider('dotSize', 'Dot Size', 0.5, 8.0, 0.1);
        html += this._paramSlider('density', 'Density', 0.0, 1.0, 0.05);

        if (current === 'stipple') {
            html += this._colorInput('inkColor', 'Ink Color');
            html += this._colorInput('paperColor', 'Paper Color');
        }
        if (current === 'risograph') {
            html += this._colorInput('ink1Color', 'Ink 1 Color');
            html += this._colorInput('ink2Color', 'Ink 2 Color');
            html += this._paramSlider('angleOffset', 'Angle Offset', 0, 90, 1);
        }
        if (current === 'cyanotype') {
            html += this._paramSlider('exposure', 'Exposure', 0.2, 3.0, 0.1);
            html += this._paramSlider('contrast', 'Contrast', 0.1, 1.5, 0.05);
            html += this._paramSlider('vignetteStrength', 'Vignette', 0.0, 1.0, 0.05);
            html += this._paramSlider('grainAmount', 'Grain', 0.0, 2.0, 0.1);
            html += this._colorInput('toneColor', 'Tone Color');
        }

        // Toggles
        html += '<hr style="border-color:#333;">';
        html += this._toggle('mirror', 'Mirror');
        html += this._toggle('showHud', 'Show HUD');
        html += this._toggle('showMesh', 'Show Mesh');

        // Audio
        html += '<hr style="border-color:#333;">';
        html += this._toggle('audioReactive', 'Audio Reactive');
        html += this._paramSlider('audioReactivity', 'Audio Reactivity', 0.0, 1.0, 0.05);

        html += '<hr style="border-color:#333;">';
        html += '<button id="btn-reset" style="width:100%;padding:6px;background:#333;color:#fff;border:1px solid #555;cursor:pointer;">Reset to Defaults</button>';

        html += '<div style="margin-top:12px;font-size:10px;color:#666;">';
        html += 'H: toggle HUD &nbsp; M: toggle mesh &nbsp; Esc: close';
        html += '</div>';

        this.el.innerHTML = html;
        this._wireEvents();
    }

    _paramSlider(key, label, min, max, step) {
        const val = this.config.get(key) ?? 0;
        return `
<div style="margin-bottom:8px;">
    <label>${label} <span id="val-${key}" style="float:right;color:#fff;">${+val.toFixed(2)}</span></label>
    <input type="range" id="sl-${key}" min="${min}" max="${max}" step="${step}" value="${val}"
        style="width:100%;">
</div>`;
    }

    _toggle(key, label) {
        const val = this.config.get(key);
        return `
<label style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
    <input type="checkbox" id="cb-${key}" ${val ? 'checked' : ''}>
    ${label}
</label>`;
    }

    _colorInput(key, label) {
        const c = this.config.get(key) || [1, 1, 1];
        const hex = '#' + c.map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
        return `
<div style="margin-bottom:8px;">
    <label>${label}</label>
    <input type="color" id="color-${key}" value="${hex}" style="width:100%;height:28px;padding:0;border:1px solid #555;">
</div>`;
    }

    _wireEvents() {
        // Effect selector
        const sel = this.el.querySelector('#sel-effect');
        if (sel) {
            sel.addEventListener('change', () => {
                this.config.set('currentEffect', sel.value);
            });
        }

        // Range sliders
        const sliders = this.el.querySelectorAll('input[type="range"]');
        sliders.forEach(sl => {
            const key = sl.id.replace('sl-', '');
            sl.addEventListener('input', () => {
                this.config.set(key, parseFloat(sl.value));
                const valSpan = this.el.querySelector(`#val-${key}`);
                if (valSpan) valSpan.textContent = parseFloat(sl.value).toFixed(2);
            });
        });

        // Checkboxes
        const checks = this.el.querySelectorAll('input[type="checkbox"]');
        checks.forEach(cb => {
            const key = cb.id.replace('cb-', '');
            cb.addEventListener('change', () => {
                this.config.set(key, cb.checked);
            });
        });

        // Color inputs
        const colors = this.el.querySelectorAll('input[type="color"]');
        colors.forEach(inp => {
            const key = inp.id.replace('color-', '');
            inp.addEventListener('input', () => {
                const hex = inp.value;
                const r = parseInt(hex.slice(1, 3), 16) / 255;
                const g = parseInt(hex.slice(3, 5), 16) / 255;
                const b = parseInt(hex.slice(5, 7), 16) / 255;
                this.config.set(key, [r, g, b]);
            });
        });

        // Reset
        const resetBtn = this.el.querySelector('#btn-reset');
        if (resetBtn) {
            resetBtn.addEventListener('click', () => {
                this.config.reset();
                this._render();
            });
        }
    }
}

// Effect registry — pluggable effect system
// Register(name, descriptor) — one file = one effect, no core edits

export class Registry {
    constructor() {
        this._effects = new Map();
        this._order = [];
        this.current = null;
    }

    register(effect) {
        if (!effect || !effect.name || !effect.fragSrc) {
            console.warn('Effect registry: invalid effect module', effect);
            return;
        }
        if (this._effects.has(effect.name)) {
            console.warn(`Effect registry: duplicate name "${effect.name}" — skipping`);
            return;
        }
        this._effects.set(effect.name, effect);
        this._order.push(effect.name);

        // Set as current if first effect
        if (!this.current) this.current = effect.name;
    }

    get(name) {
        return this._effects.get(name) || null;
    }

    list() {
        return this._order.map(name => ({
            name,
            label: this._effects.get(name).label || name,
        }));
    }

    setCurrent(name) {
        if (this._effects.has(name)) {
            this.current = name;
            return true;
        }
        return false;
    }

    getCurrent() {
        return this._effects.get(this.current) || null;
    }

    iterate() {
        const idx = this._order.indexOf(this.current);
        const next = this._order[(idx + 1) % this._order.length];
        this.current = next;
        return this.getCurrent();
    }
}

// Plain-words notices on the picture. A notice is a sentence, never a code. Optional action
// buttons are built with DOM calls, never with markup from data.

const ORDER = ['server', 'webgl', 'camera', 'effect', 'lost', 'face', 'audio', 'save', 'conflict'];

export function createNotices(container) {
    const items = new Map();
    const listeners = new Set();

    function render() {
        const nodes = [];
        for (const key of ORDER) {
            const item = items.get(key);
            if (!item) continue;
            const line = document.createElement('p');
            line.className = 'notice';
            line.dataset.notice = key;
            const text = document.createElement('span');
            text.textContent = item.text;
            line.append(text);
            if (item.action) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'notice-action';
                btn.textContent = item.action.label;
                btn.addEventListener('click', item.action.run);
                line.append(' ', btn);
            }
            nodes.push(line);
        }
        container.replaceChildren(...nodes);
        for (const fn of listeners) fn(texts());
    }

    function texts() {
        return ORDER.filter((k) => items.has(k)).map((k) => items.get(k).text);
    }

    return {
        set(key, text, action = null) {
            const previous = items.get(key);
            if (previous && previous.text === text && previous.action === action) return;
            items.set(key, { text, action });
            render();
        },
        clear(key) {
            if (items.delete(key)) render();
        },
        has(key) {
            return items.has(key);
        },
        texts,
        onChange(fn) {
            listeners.add(fn);
        },
    };
}

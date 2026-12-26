// Start and error cards: one card at a time on the near-black page, before the picture runs.
// The markup lives in index.html; this module only chooses which card shows. Buttons are
// wired by the caller. Focus moves to the card's button only when nothing else has focus, so a
// card that appears later never takes focus from the settings panel.

export const CARD_NAMES = ['start', 'refused', 'no-camera', 'busy', 'graphics'];

export function createGate(root, { onStart, onTryAgain, onReload }) {
    const cards = new Map();
    for (const name of CARD_NAMES) {
        const card = root.querySelector(`[data-card="${name}"]`);
        if (card) cards.set(name, card);
    }
    let current = null;

    const startButton = root.querySelector('[data-action="start"]');
    if (startButton) startButton.addEventListener('click', () => onStart());
    for (const button of root.querySelectorAll('[data-action="retry"]')) {
        button.addEventListener('click', () => onTryAgain());
    }
    for (const button of root.querySelectorAll('[data-action="reload"]')) {
        button.addEventListener('click', () => onReload());
    }

    function focusPrimary(card) {
        const active = document.activeElement;
        if (active && active !== document.body && !root.contains(active)) return;
        const primary = card.querySelector('.button.primary');
        if (primary) primary.focus();
    }

    return {
        // name: one of CARD_NAMES, or null to hide the gate.
        show(name) {
            if (name === current) return;
            const was = current;
            current = name;
            for (const [key, card] of cards) card.hidden = key !== name;
            root.hidden = name === null;
            root.dataset.card = name || '';
            if (name && name !== was) focusPrimary(cards.get(name));
        },
        current() {
            return current;
        },
    };
}

// The hint after the start: shown once, for a while, then it goes away by itself.
export function createHint(node, { visibleMs = 9000, fadeMs = 400 } = {}) {
    let showTimer = null;
    let hideTimer = null;
    let shown = false;

    function clear() {
        if (showTimer !== null) clearTimeout(showTimer);
        if (hideTimer !== null) clearTimeout(hideTimer);
        showTimer = null;
        hideTimer = null;
    }

    return {
        // Called once the picture is running. Does nothing after the first time.
        showOnce() {
            if (shown) return;
            shown = true;
            node.classList.remove('leaving');
            node.hidden = false;
            hideTimer = setTimeout(() => {
                node.classList.add('leaving');
                showTimer = setTimeout(() => {
                    node.hidden = true;
                    node.classList.remove('leaving');
                    showTimer = null;
                }, fadeMs);
                hideTimer = null;
            }, visibleMs);
        },
        visible() {
            return !node.hidden;
        },
        dismiss() {
            clear();
            node.hidden = true;
            node.classList.remove('leaving');
        },
    };
}

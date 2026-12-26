// Settings sync: local state, debounced saves, one request in flight, and the 409 rule.
// The newest server state wins on a conflict: local changes that were not yet saved are dropped
// and the page says so. Pending changes are sent with keepalive when the page is closing.

import { backoffDelay } from './retry.js';
import { mergePatch, changedKeys } from './settings.js';

export const SAVE_DEBOUNCE_MS = 300;
export const SAVE_MAX_WAIT_MS = 2000;

// send(revision, settings, { keepalive }) resolves { revision, settings } on success.
// It rejects with { status, body } for an HTTP error, or with another error for a network failure.
export function createSettingsSync({
    map,
    initial,
    send,
    debounceMs = SAVE_DEBOUNCE_MS,
    maxWaitMs = SAVE_MAX_WAIT_MS,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
    now = () => Date.now(),
    retryDelay = backoffDelay,
}) {
    let revision = initial.revision;
    let settings = { ...initial.settings };
    let dirty = false;
    let inFlight = null;
    let debounceTimer = null;
    let retryTimer = null;
    let firstDirtyAt = null;
    let failures = 0;
    const listeners = new Set();

    function emit(event) {
        for (const fn of listeners) fn(event);
    }

    function clearDebounce() {
        if (debounceTimer !== null) {
            clearTimer(debounceTimer);
            debounceTimer = null;
        }
    }

    function clearRetry() {
        if (retryTimer !== null) {
            clearTimer(retryTimer);
            retryTimer = null;
        }
    }

    function scheduleFlush() {
        clearDebounce();
        const elapsed = firstDirtyAt === null ? 0 : now() - firstDirtyAt;
        const wait = Math.max(0, Math.min(debounceMs, maxWaitMs - elapsed));
        debounceTimer = setTimer(() => {
            debounceTimer = null;
            flush();
        }, wait);
    }

    function adopt(rev, next, reason) {
        revision = rev;
        settings = { ...next };
        emit({ type: 'settings', reason, revision, settings: { ...settings } });
    }

    async function flush({ keepalive = false } = {}) {
        if (inFlight) return inFlight;
        if (!dirty) return null;
        clearDebounce();
        clearRetry();
        const sentSettings = { ...settings };
        const sentRevision = revision;
        dirty = false;
        firstDirtyAt = null;
        emit({ type: 'status', status: 'saving' });
        inFlight = (async () => {
            try {
                const result = await send(sentRevision, sentSettings, { keepalive });
                failures = 0;
                revision = Math.max(revision, result.revision);
                emit({ type: 'status', status: 'saved', revision });
                if (dirty) scheduleFlush();
                return result;
            } catch (err) {
                const status = err && typeof err.status === 'number' ? err.status : 0;
                if (status === 409) {
                    const body = err.body || {};
                    failures = 0;
                    dirty = false;
                    firstDirtyAt = null;
                    clearDebounce();
                    const serverSettings = body.settings;
                    if (serverSettings && Number.isInteger(body.revision)) {
                        const before = { ...settings };
                        adopt(body.revision, serverSettings, 'conflict');
                        emit({ type: 'status', status: 'conflict', changed: changedKeys(before, settings) });
                    }
                    return null;
                }
                if (status >= 400 && status < 500) {
                    // The server refused the content itself. Retrying would not help.
                    dirty = false;
                    emit({ type: 'status', status: 'rejected', message: (err.body && err.body.error) || 'refused' });
                    return null;
                }
                // Network failure or server error: keep the value and try again.
                dirty = true;
                if (firstDirtyAt === null) firstDirtyAt = now();
                failures += 1;
                emit({ type: 'status', status: 'unsaved', failures });
                clearRetry();
                retryTimer = setTimer(() => {
                    retryTimer = null;
                    flush();
                }, retryDelay(failures - 1));
                return null;
            } finally {
                inFlight = null;
                if (dirty && !retryTimer && debounceTimer === null) {
                    scheduleFlush();
                }
            }
        })();
        return inFlight;
    }

    return {
        get revision() {
            return revision;
        },
        get settings() {
            return { ...settings };
        },
        get dirty() {
            return dirty;
        },
        onEvent(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        update(patch) {
            const merged = mergePatch(map, settings, patch);
            if (merged.changed.length === 0) return [];
            settings = merged.settings;
            dirty = true;
            if (firstDirtyAt === null) firstDirtyAt = now();
            emit({ type: 'settings', reason: 'local', revision, settings: { ...settings }, changed: merged.changed });
            scheduleFlush();
            return merged.changed;
        },
        // Sends at once; used by tests and by the page when it closes.
        flushNow() {
            return flush();
        },
        // Sends pending changes with keepalive so they survive the page closing.
        flushOnClose() {
            if (!dirty) return null;
            if (!inFlight) return flush({ keepalive: true });
            // A save is under way and the page may be gone before it answers: send the newest value
            // now, with the revision that save produces. If the page stays, the answer is still used.
            clearDebounce();
            clearRetry();
            dirty = false;
            firstDirtyAt = null;
            return send(revision + 1, { ...settings }, { keepalive: true }).then(
                (result) => {
                    revision = Math.max(revision, result.revision);
                    return result;
                },
                () => {
                    dirty = true;
                    if (firstDirtyAt === null) firstDirtyAt = now();
                    scheduleFlush();
                    return null;
                },
            );
        },
        // Replaces state with the server's (used when presets are applied).
        adoptServer(rev, next) {
            dirty = false;
            clearDebounce();
            clearRetry();
            adopt(rev, next, 'server');
        },
        stop() {
            clearDebounce();
            clearRetry();
        },
    };
}

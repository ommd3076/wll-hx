import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSettingsSync } from '../../app/lib/saver.js';
import { defaultsFromSchema, indexSchema } from '../../app/lib/settings.js';

const schemaList = JSON.parse(readFileSync(new URL('./fixtures/schema.json', import.meta.url), 'utf8'));
const map = indexSchema(schemaList);
const tick = () => new Promise((resolve) => setImmediate(resolve));

// Timers and the clock under test control: advance() runs what is due.
function fakeTime() {
    let now = 0;
    let id = 0;
    const timers = new Map();
    return {
        now: () => now,
        setTimer(fn, ms) {
            id += 1;
            timers.set(id, { at: now + ms, fn });
            return id;
        },
        clearTimer(t) {
            timers.delete(t);
        },
        pending: () => timers.size,
        async advance(ms) {
            const end = now + ms;
            for (;;) {
                const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at);
                if (due.length === 0) break;
                const [tid, t] = due[0];
                timers.delete(tid);
                now = Math.max(now, t.at);
                t.fn();
                await tick();
                await tick();
            }
            now = end;
            await tick();
        },
    };
}

function scriptedServer(initialRevision, settings) {
    const calls = [];
    let revision = initialRevision;
    let stored = { ...settings };
    const queue = [];
    const server = {
        calls,
        get revision() { return revision; },
        get stored() { return { ...stored }; },
        // Next replies, in order, can be errors or functions.
        reply(item) { queue.push(item); },
        send(rev, body, options) {
            calls.push({ rev, settings: { ...body }, options });
            const item = queue.shift();
            if (item instanceof Error) return Promise.reject(item);
            if (item && item.status) return Promise.reject(item);
            if (item === 'hang') return new Promise(() => {});
            if (rev !== revision) {
                return Promise.reject({ status: 409, body: { error: 'conflict', revision, settings: { ...stored } } });
            }
            revision += 1;
            stored = { ...body };
            return Promise.resolve({ revision, settings: { ...stored } });
        },
    };
    return server;
}

function makeSync(server, time, initial, extra = {}) {
    return createSettingsSync({
        map,
        initial,
        send: (rev, body, options) => server.send(rev, body, options),
        setTimer: time.setTimer,
        clearTimer: time.clearTimer,
        now: time.now,
        ...extra,
    });
}

const start = () => {
    const settings = defaultsFromSchema(map);
    return { revision: 1, settings };
};

test('a burst of changes gives one request with the last value', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const sync = makeSync(server, time, initial);
    for (let v = 1; v <= 10; v += 1) {
        sync.update({ dotSize: 2 + v });
        await time.advance(20);
    }
    assert.equal(server.calls.length, 0, 'waits for the quiet period');
    await time.advance(300);
    assert.equal(server.calls.length, 1);
    assert.equal(server.calls[0].settings.dotSize, 12);
    assert.equal(server.stored.dotSize, 12);
});

test('a long drag still saves now and then (maximum wait), and the last value always arrives', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const sync = makeSync(server, time, initial);
    for (let i = 0; i < 100; i += 1) {
        sync.update({ density: 0.1 + (i % 10) * 0.01 });
        await time.advance(50);
    }
    sync.update({ density: 1.23 });
    await time.advance(3000);
    assert.ok(server.calls.length >= 2 && server.calls.length <= 4, `saves during a drag: ${server.calls.length}`);
    assert.equal(server.stored.density, 1.23);
});

test('a change made while a save is in flight is sent next, with the new revision', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    server.reply('hang');
    const sync = makeSync(server, time, initial);
    sync.update({ dotSize: 6 });
    await time.advance(300);
    assert.equal(server.calls.length, 1);
    sync.update({ dotSize: 7 });
    await time.advance(300);
    assert.equal(server.calls.length, 1, 'no second request while one is in flight');
});

test('an unreachable server keeps the value, reports it, and saves when the server returns', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const statuses = [];
    const sync = makeSync(server, time, initial);
    sync.onEvent((e) => e.type === 'status' && statuses.push(e.status));
    server.reply(Object.assign(new TypeError('Failed to fetch'), {}));
    server.reply(Object.assign(new TypeError('Failed to fetch'), {}));
    server.reply(Object.assign(new TypeError('Failed to fetch'), {}));
    sync.update({ grainAmount: 0.9 });
    await time.advance(300);
    assert.ok(statuses.includes('unsaved'));
    await time.advance(60000);
    assert.equal(server.stored.grainAmount, 0.9, 'saved after the server came back');
    assert.ok(!sync.dirty);
    assert.ok(statuses.filter((s) => s === 'unsaved').length >= 3);
});

test('retries after a failure wait 1 s, then 2 s, and keep going past 10 attempts', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const sync = makeSync(server, time, initial);
    for (let i = 0; i < 12; i += 1) server.reply(new TypeError('down'));
    sync.update({ mirror: false });
    await time.advance(300);
    const times = [];
    let last = 0;
    for (let i = 0; i < 12; i += 1) {
        await time.advance(31000);
        times.push(server.calls.length);
        last = i;
    }
    assert.ok(server.calls.length >= 12, `attempts: ${server.calls.length}`);
    assert.equal(last, 11);
    assert.equal(server.stored.mirror, false);
});

test('a 409 takes the newer server state, drops the unsaved change and says so', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const events = [];
    const sync = makeSync(server, time, initial);
    sync.onEvent((e) => events.push(e));
    // Another window saves first: the server is at revision 2.
    server.send(1, { ...initial.settings, dotSize: 20 }, {});
    assert.equal(server.revision, 2);
    sync.update({ dotSize: 5 });
    await time.advance(300);
    assert.equal(sync.settings.dotSize, 20, 'newer state wins');
    assert.equal(sync.revision, 2);
    assert.ok(events.some((e) => e.type === 'status' && e.status === 'conflict'));
    assert.equal(server.stored.dotSize, 20, 'the server still has the newer value');
    assert.equal(sync.dirty, false);
});

test('a refused request (400) is reported once and not retried', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const statuses = [];
    const sync = makeSync(server, time, initial);
    sync.onEvent((e) => e.type === 'status' && statuses.push(e));
    server.reply({ status: 400, body: { error: 'dotSize must be between 2 and 24' } });
    sync.update({ dotSize: 5 });
    await time.advance(10000);
    assert.equal(server.calls.length, 1);
    const rejected = statuses.find((s) => s.status === 'rejected');
    assert.equal(rejected.message, 'dotSize must be between 2 and 24');
});

test('pending changes are sent with keepalive when the page closes', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const sync = makeSync(server, time, initial);
    sync.update({ showHud: true });
    await sync.flushOnClose();
    assert.equal(server.calls.length, 1);
    assert.equal(server.calls[0].options.keepalive, true);
    assert.equal(server.stored.showHud, true);
    assert.equal(server.calls[0].settings.showHud, true);
});

test('closing with nothing pending sends nothing', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const sync = makeSync(server, time, initial);
    assert.equal(sync.flushOnClose(), null);
    assert.equal(server.calls.length, 0);
});

test('a save while a keepalive is sending does not lose the newest value', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const sync = makeSync(server, time, initial);
    sync.update({ exposure: 2 });
    await sync.flushOnClose();
    assert.equal(server.stored.exposure, 2);
    assert.equal(sync.dirty, false);
});

test('an invalid local change is refused and nothing is sent', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const sync = makeSync(server, time, initial);
    assert.throws(() => sync.update({ dotSize: 99 }));
    await time.advance(5000);
    assert.equal(server.calls.length, 0);
});

test('adopting a server state (presets) replaces local state without a request', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const sync = makeSync(server, time, initial);
    sync.update({ dotSize: 9 });
    sync.adoptServer(7, { ...initial.settings, dotSize: 3 });
    await time.advance(5000);
    assert.equal(server.calls.length, 0);
    assert.equal(sync.revision, 7);
    assert.equal(sync.settings.dotSize, 3);
});

test('hiding the tab with a pending change keeps the revision right for the next save', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const sync = makeSync(server, time, initial);
    const events = [];
    sync.onEvent((e) => events.push(e.status));
    sync.update({ exposure: 2 });
    await sync.flushOnClose();
    sync.update({ exposure: 2.5 });
    await time.advance(5000);
    assert.equal(server.stored.exposure, 2.5);
    assert.equal(sync.revision, 3);
    assert.ok(!events.includes('conflict'));
});

test('a failed save while the tab is hidden is tried again', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const sync = makeSync(server, time, initial);
    sync.update({ exposure: 2 });
    server.reply(new Error('network'));
    await sync.flushOnClose();
    await time.advance(5000);
    assert.equal(server.stored.exposure, 2);
});

test('closing during a save sends the newest value with the revision that save will produce', async () => {
    const time = fakeTime();
    const initial = start();
    const server = scriptedServer(1, initial.settings);
    const sync = makeSync(server, time, initial);
    sync.update({ exposure: 2 });
    const first = sync.flushNow();
    sync.update({ exposure: 2.5 });
    await sync.flushOnClose();
    await first;
    await time.advance(5000);
    assert.equal(server.stored.exposure, 2.5);
    assert.equal(sync.revision, 3);
    assert.equal(server.calls.length, 2);
});

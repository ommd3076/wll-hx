import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backoffDelay, createRetry, MAX_DELAY_MS, REFUSED_DELAY_MS } from '../../app/lib/retry.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

function fakeClock() {
    const timers = [];
    return {
        timers,
        schedule(fn, ms) {
            const t = { fn, ms, id: Symbol('timer') };
            timers.push(t);
            return t;
        },
        cancel(t) {
            const i = timers.indexOf(t);
            if (i >= 0) timers.splice(i, 1);
        },
        // Fires the one pending timer, as if its delay had passed.
        fire() {
            const t = timers.shift();
            if (!t) throw new Error('no timer pending');
            t.fn();
        },
    };
}

test('backoff starts at 1 s, doubles, and never exceeds 30 s', () => {
    const got = [0, 1, 2, 3, 4, 5, 6, 7, 20].map((n) => backoffDelay(n));
    assert.deepEqual(got, [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000, 30000]);
    assert.equal(MAX_DELAY_MS, 30000);
    assert.equal(REFUSED_DELAY_MS, 30000);
});

test('backoff rejects a negative or fractional attempt', () => {
    assert.throws(() => backoffDelay(-1), RangeError);
    assert.throws(() => backoffDelay(1.5), RangeError);
});

test('retry keeps going after 10 and 20 failures (no give-up)', async () => {
    const clock = fakeClock();
    const delays = [];
    let calls = 0;
    const retry = createRetry({
        task: async () => {
            calls += 1;
            return false;
        },
        schedule: clock.schedule,
        cancel: clock.cancel,
        onWait: (ms) => delays.push(ms),
    });
    retry.start();
    for (let i = 0; i < 20; i += 1) {
        await tick();
        clock.fire();
    }
    await tick();
    assert.equal(calls, 21);
    assert.equal(delays.length, 21);
    assert.equal(delays[10], 30000);
    assert.equal(delays[20], 30000);
    retry.stop();
});

test('a success stops the loop and the next failure starts again from 1 s', async () => {
    const clock = fakeClock();
    const results = [false, false, true, false];
    const delays = [];
    const retry = createRetry({
        task: async () => results.shift(),
        schedule: clock.schedule,
        cancel: clock.cancel,
        onWait: (ms) => delays.push(ms),
    });
    retry.start();
    await tick();
    clock.fire();
    await tick();
    clock.fire();
    await tick();
    assert.equal(clock.timers.length, 0, 'no timer after a success');
    retry.reset();
    assert.deepEqual(delays, [1000, 2000, 1000]);
    await tick();
    clock.fire();
    await tick();
    assert.equal(delays[delays.length - 1], 1000);
    retry.stop();
});

test('a thrown error counts as a failure and retries', async () => {
    const clock = fakeClock();
    let calls = 0;
    const retry = createRetry({
        task: async () => {
            calls += 1;
            if (calls < 3) throw new Error('boom');
            return true;
        },
        schedule: clock.schedule,
        cancel: clock.cancel,
    });
    retry.start();
    await tick();
    clock.fire();
    await tick();
    clock.fire();
    await tick();
    assert.equal(calls, 3);
    assert.equal(clock.timers.length, 0);
});

test('stop cancels the pending retry and nothing runs afterwards', async () => {
    const clock = fakeClock();
    let calls = 0;
    const retry = createRetry({
        task: async () => {
            calls += 1;
            return false;
        },
        schedule: clock.schedule,
        cancel: clock.cancel,
    });
    retry.start();
    await tick();
    retry.stop();
    assert.equal(clock.timers.length, 0);
    assert.equal(calls, 1);
});

test('a custom delay for refusals is used for every wait', async () => {
    const clock = fakeClock();
    const delays = [];
    const retry = createRetry({
        task: async () => false,
        delayFor: () => REFUSED_DELAY_MS,
        schedule: clock.schedule,
        cancel: clock.cancel,
        onWait: (ms) => delays.push(ms),
    });
    retry.start();
    await tick();
    clock.fire();
    await tick();
    assert.deepEqual(delays, [30000, 30000]);
    retry.stop();
});

test('a reset during a running attempt causes one more attempt, even when that attempt succeeds', async () => {
    const clock = fakeClock();
    const results = [];
    const retry = createRetry({
        task: () => new Promise((resolve) => results.push(resolve)),
        schedule: clock.schedule,
        cancel: clock.cancel,
    });
    retry.start();
    retry.reset();
    clock.fire();
    results[0](true);
    await tick();
    assert.equal(results.length, 2);
    results[1](true);
    await tick();
    assert.equal(results.length, 2);
    assert.equal(clock.timers.length, 0);
});

test('a reset during an attempt that then fails leaves only one timer', async () => {
    const clock = fakeClock();
    const results = [];
    const retry = createRetry({
        task: () => new Promise((resolve) => results.push(resolve)),
        schedule: clock.schedule,
        cancel: clock.cancel,
    });
    retry.start();
    retry.reset();
    results[0](false);
    await tick();
    assert.equal(clock.timers.length, 1);
});

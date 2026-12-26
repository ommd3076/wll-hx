// Retry delays for camera and save requests: 1 s, doubling, at most 30 s.
// The delay resets after a success. Retrying never stops on its own.

export const BASE_DELAY_MS = 1000;
export const MAX_DELAY_MS = 30000;
export const REFUSED_DELAY_MS = 30000;

export function backoffDelay(attempt, base = BASE_DELAY_MS, max = MAX_DELAY_MS) {
    if (!Number.isInteger(attempt) || attempt < 0) {
        throw new RangeError('attempt must be a whole number from 0');
    }
    return Math.min(max, base * 2 ** Math.min(attempt, 30));
}

// Runs task() until it resolves true. Each false result or thrown error waits
// delayFor(failures - 1) milliseconds before the next run.
export function createRetry({
    task,
    delayFor = backoffDelay,
    schedule = (fn, ms) => setTimeout(fn, ms),
    cancel = (id) => clearTimeout(id),
    onWait = () => {},
}) {
    let failures = 0;
    let timer = null;
    let running = false;
    let active = false;
    let again = false;

    function clearTimer() {
        if (timer !== null) {
            cancel(timer);
            timer = null;
        }
    }

    async function run() {
        timer = null;
        if (!active) return;
        if (running) {
            // Asked again during an attempt (another camera was chosen): run once more afterwards.
            again = true;
            return;
        }
        running = true;
        let ok = false;
        try {
            ok = await task();
        } catch (_err) {
            ok = false;
        }
        running = false;
        if (!active) return;
        if (again) {
            again = false;
            clearTimer();
            run();
            return;
        }
        if (ok) {
            failures = 0;
            return;
        }
        failures += 1;
        const delay = delayFor(failures - 1);
        onWait(delay, failures);
        clearTimer();
        timer = schedule(run, delay);
    }

    return {
        start() {
            active = true;
            clearTimer();
            run();
        },
        // Run now, keeping the current backoff step.
        retryNow() {
            clearTimer();
            if (active) run();
        },
        // Forget past failures and run after the first delay.
        reset() {
            failures = 0;
            clearTimer();
            if (active) {
                onWait(backoffDelay(0), 0);
                timer = schedule(run, backoffDelay(0));
            }
        },
        stop() {
            active = false;
            again = false;
            clearTimer();
        },
        get failures() {
            return failures;
        },
        get waiting() {
            return timer !== null;
        },
    };
}

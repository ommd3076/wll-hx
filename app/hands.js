// Hand tracking with the vendored MediaPipe Tasks bundle, two hands, VIDEO mode.
// Nothing is fetched from another host. A missing or changed hand model turns hand tracking off
// with a message; face tracking and every effect keep working.

import { shouldDetect } from './lib/face-math.js';
import { VENDOR_BUNDLE, VENDOR_WASM } from './face.js';

export const VENDOR_HAND_MODEL = '/vendor/models/hand_landmarker.task';
export const HAND_MODEL_FILE = 'models/hand_landmarker.task';

// True when the page can use the hand model: the server did not report it missing or changed.
export function handModelAvailable(vendor) {
    if (!vendor || vendor.status !== 'ok') return false;
    const files = Array.isArray(vendor.files) ? vendor.files : [];
    return !files.includes(HAND_MODEL_FILE);
}

export class HandTracker {
    constructor({ onState, importer = (url) => import(url) }) {
        this.onState = onState;
        this.importer = importer;
        this.state = 'off';
        this.landmarker = null;
        this.hands = null;
        this.lastDetectAt = null;
        this.generation = 0;
        this.testHands = undefined; // test hook: when set, used instead of the camera
    }

    setState(state) {
        if (this.state === state) return;
        this.state = state;
        this.onState(state);
    }

    // vendor: the vendor block from /api/state.
    async start(vendor) {
        this.generation += 1;
        const generation = this.generation;
        if (!handModelAvailable(vendor)) {
            this.setState('missing');
            return false;
        }
        this.setState('starting');
        let vision;
        try {
            vision = await this.importer(VENDOR_BUNDLE);
        } catch (_err) {
            if (generation === this.generation) this.setState('off');
            return false;
        }
        for (const delegate of ['GPU', 'CPU']) {
            try {
                const fileset = await vision.FilesetResolver.forVisionTasks(VENDOR_WASM);
                const landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
                    baseOptions: { modelAssetPath: VENDOR_HAND_MODEL, delegate },
                    runningMode: 'VIDEO',
                    numHands: 2,
                });
                if (generation !== this.generation) {
                    if (landmarker.close) landmarker.close();
                    return false;
                }
                this.landmarker = landmarker;
                this.setState('on');
                return true;
            } catch (_err) {
                // Try the next delegate.
            }
        }
        if (generation === this.generation) this.setState('off');
        return false;
    }

    stop() {
        this.generation += 1;
        if (this.landmarker && this.landmarker.close) {
            try {
                this.landmarker.close();
            } catch (_err) {
                // Nothing to do for a landmarker that already failed.
            }
        }
        this.landmarker = null;
        this.hands = null;
        this.setState('off');
    }

    // Returns the detected hands this frame as landmark arrays (possibly empty), or null when the
    // tracker is off. Runs the model at most 15 times per second.
    update(video, now) {
        if (this.testHands !== undefined) return this.testHands;
        if (this.state !== 'on' || !this.landmarker) return null;
        if (!video || video.readyState < 2 || video.videoWidth === 0) return this.hands || [];
        if (!shouldDetect(now, this.lastDetectAt)) return this.hands || [];
        this.lastDetectAt = now;
        let result;
        try {
            result = this.landmarker.detectForVideo(video, now);
        } catch (_err) {
            this.stop();
            return null;
        }
        const list = (result && result.landmarks) || [];
        this.hands = list.map((hand) => hand.map((p) => ({ x: p.x, y: p.y })));
        return this.hands;
    }

    // Test hook: the browser test sets hand points directly. null removes the override.
    setTestHands(hands) {
        this.testHands = hands === null ? undefined : hands;
    }
}

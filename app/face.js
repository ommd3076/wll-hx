// Face tracking with the vendored MediaPipe Tasks bundle. Nothing is fetched from another host.
// Any failure (missing or changed files, no GPU and no CPU path, bad frames) turns tracking off
// and leaves every effect working.

import { EMPTY_FACE, boundingCircle, shouldDetect, smoothFace } from './lib/face-math.js';

export const VENDOR_BUNDLE = '/vendor/tasks-vision/vision_bundle.mjs';
export const VENDOR_WASM = '/vendor/tasks-vision/wasm';
export const VENDOR_MODEL = '/vendor/models/face_landmarker.task';

export class FaceTracker {
    constructor({ onState, importer = (url) => import(url) }) {
        this.onState = onState;
        this.importer = importer;
        this.state = 'off';
        this.landmarker = null;
        this.face = { ...EMPTY_FACE };
        this.points = null;
        this.lastDetectAt = null;
        this.detections = 0;
        this.generation = 0;
    }

    setState(state) {
        if (this.state === state) return;
        this.state = state;
        this.onState(state);
    }

    // vendorStatus: "ok" | "missing" | "tampered" from /api/state.
    async start(vendorStatus) {
        this.generation += 1;
        const generation = this.generation;
        this.setState('starting');
        if (vendorStatus !== 'ok') {
            this.setState('off');
            return false;
        }
        let vision;
        try {
            vision = await this.importer(VENDOR_BUNDLE);
        } catch (_err) {
            if (generation === this.generation) this.setState('off');
            return false;
        }
        const delegates = ['GPU', 'CPU'];
        for (const delegate of delegates) {
            try {
                const fileset = await vision.FilesetResolver.forVisionTasks(VENDOR_WASM);
                const landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
                    baseOptions: { modelAssetPath: VENDOR_MODEL, delegate },
                    runningMode: 'VIDEO',
                    numFaces: 1,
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
                // Closing a landmarker that already failed has nothing to do.
            }
        }
        this.landmarker = null;
        this.face = { ...EMPTY_FACE };
        this.points = null;
        this.setState('off');
    }

    // Called every frame. Runs the model at most 15 times per second.
    update(video, now, frameAspect) {
        if (this.state !== 'on' || !this.landmarker) return this.face;
        if (!video || video.readyState < 2 || video.videoWidth === 0) return this.face;
        if (!shouldDetect(now, this.lastDetectAt)) return this.face;
        this.lastDetectAt = now;
        let result;
        try {
            result = this.landmarker.detectForVideo(video, now);
        } catch (_err) {
            this.stop();
            return this.face;
        }
        this.detections += 1;
        const landmarks = result && result.faceLandmarks && result.faceLandmarks[0];
        if (!landmarks || landmarks.length === 0) {
            this.points = null;
            this.face = smoothFace(this.face, null);
            return this.face;
        }
        this.points = landmarks.map((p) => ({ x: p.x, y: p.y }));
        const circle = boundingCircle(this.points, frameAspect);
        this.face = smoothFace(this.face, circle);
        return this.face;
    }
}

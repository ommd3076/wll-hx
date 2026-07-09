// MediaPipe FaceLandmarker wrapper
// Loads from CDN (laptop dev) or local files (Pi kiosk)
// Returns null landmarks on failure — never throws

// CDN URLs for when local files aren't available
const CDN_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm';
const MODEL_CDN = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task';

// Local paths (relative to page URL, so app/index.html → ../models/)
const LOCAL_WASM_DIR = '../models/';
const LOCAL_MODEL = '../models/face_landmarker.task';

export class FaceTracker {
    constructor() {
        this.landmarker = null;
        this.ready = false;
        this.lastResult = null;
        this._initPromise = null;
    }

    async init() {
        if (this._initPromise) return this._initPromise;
        this._initPromise = this._doInit();
        return this._initPromise;
    }

    async _doInit() {
        try {
            // Try local MediaPipe import first (for Pi offline deployment)
            let FaceLandmarker, FilesetResolver;
            let wasmDir = LOCAL_WASM_DIR;
            let modelPath = LOCAL_MODEL;
            let localOk = false;

            try {
                const mod = await import(/* webpackIgnore: true */ '../../models/vision_wasm_internal.js');
                FaceLandmarker = mod.FaceLandmarker;
                FilesetResolver = mod.FilesetResolver;
                localOk = true;
            } catch (_) {
                // Local import failed — try CDN globals (from <script> tag in index.html)
                if (typeof window.FaceLandmarker !== 'undefined' && typeof window.FilesetResolver !== 'undefined') {
                    FaceLandmarker = window.FaceLandmarker;
                    FilesetResolver = window.FilesetResolver;
                    // Use CDN for WASM dir and model when using CDN library
                    wasmDir = CDN_BASE;
                    modelPath = MODEL_CDN;
                } else {
                    // Last resort: dynamic import from CDN
                    const cdnMod = await import(/* webpackIgnore: true */ `${CDN_BASE}/vision_wasm_internal.js`);
                    // The CDN bundle exports differently — check both patterns
                    FaceLandmarker = cdnMod.FaceLandmarker || (typeof window !== 'undefined' && window.FaceLandmarker);
                    FilesetResolver = cdnMod.FilesetResolver || (typeof window !== 'undefined' && window.FilesetResolver);
                    wasmDir = CDN_BASE;
                    modelPath = MODEL_CDN;
                }
            }

            if (!FaceLandmarker || !FilesetResolver) {
                throw new Error('MediaPipe library not available');
            }

            const vision = await FilesetResolver.forVisionTasks(wasmDir);

            this.landmarker = await FaceLandmarker.createFromOptions(vision, {
                baseOptions: {
                    modelAssetPath: modelPath,
                    delegate: 'GPU',
                },
                runningMode: 'VIDEO',
                numFaces: 1,
                outputFaceBlendshapes: false,
                outputFacialTransformationMatrixes: false,
            });

            this.ready = true;
            console.log('FaceTracker: initialized');
        } catch (e) {
            console.warn('FaceTracker: init failed, running without tracking:', e);
            this.ready = false;
        }
        return this;
    }

    detect(video, timestamp) {
        if (!this.ready || !this.landmarker) return null;

        try {
            const result = this.landmarker.detectForVideo(video, timestamp);
            if (result && result.faceLandmarks && result.faceLandmarks.length > 0) {
                this.lastResult = result.faceLandmarks[0];
            } else {
                this.lastResult = null;
            }
        } catch (e) {
            // Tracking failed this frame — return previous or null
            if (!this.lastResult) return null;
        }
        return this.lastResult;
    }

    close() {
        if (this.landmarker) {
            try { this.landmarker.close(); } catch (_) {}
            this.landmarker = null;
        }
        this.ready = false;
        this.lastResult = null;
    }
}

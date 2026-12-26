// Camera capture with endless retries. Refusals retry slowly and can be retried by a button.
// A lost track (ended or muted) starts again from the first delay. A device change retries at once.

import { createRetry, backoffDelay, REFUSED_DELAY_MS } from './lib/retry.js';

export const CAMERA_STATES = ['idle', 'starting', 'running', 'no-camera', 'refused', 'busy', 'lost'];

const REFUSED_ERRORS = new Set(['NotAllowedError', 'SecurityError']);
const MISSING_ERRORS = new Set(['NotFoundError', 'OverconstrainedError', 'DevicesNotFoundError']);
// The device exists but another app holds it, or the system cannot start the track.
const BUSY_ERRORS = new Set(['NotReadableError', 'TrackStartError']);

export class CameraManager {
    // video: the hidden <video> element that receives the stream.
    constructor({ video, getDeviceId, onState, mediaDevices = navigator.mediaDevices, schedule, cancel }) {
        this.video = video;
        this.getDeviceId = getDeviceId;
        this.onState = onState;
        this.media = mediaDevices;
        // 'idle' until start() is called: the page waits for the Start camera button first.
        this.state = 'idle';
        this.stream = null;
        this.attempts = 0;
        this.retry = createRetry({
            task: () => this._attempt(),
            delayFor: (failure) => (this.state === 'refused' ? REFUSED_DELAY_MS : backoffDelay(failure)),
            schedule,
            cancel,
        });
        this._onDeviceChange = () => {
            if (this.state !== 'running') this.retry.reset();
        };
        this._onTrackEnd = (event) => this._lost(event.target);
    }

    setState(state) {
        if (this.state === state) return;
        this.state = state;
        this.onState(state);
    }

    start() {
        if (this.media && this.media.addEventListener) {
            this.media.addEventListener('devicechange', this._onDeviceChange);
        }
        this.setState('starting');
        this.retry.start();
    }

    // Switches to the device named in settings: drops the current stream and starts again.
    restart() {
        this._stopStream();
        this.setState('starting');
        this.retry.reset();
    }

    // Used by the "Try again" button after a refusal.
    tryAgain() {
        this.retry.retryNow();
    }

    stop() {
        this.retry.stop();
        if (this.media && this.media.removeEventListener) {
            this.media.removeEventListener('devicechange', this._onDeviceChange);
        }
        this._stopStream();
    }

    _stopStream() {
        if (this.stream) {
            for (const track of this.stream.getTracks()) {
                track.removeEventListener('ended', this._onTrackEnd);
                track.removeEventListener('mute', this._onTrackEnd);
                track.stop();
            }
            this.stream = null;
        }
        if (this.video) this.video.srcObject = null;
    }

    async _getStream(deviceId) {
        const base = { width: { ideal: 1280 }, height: { ideal: 720 } };
        if (deviceId) {
            try {
                return await this.media.getUserMedia({ video: { ...base, deviceId: { exact: deviceId } }, audio: false });
            } catch (err) {
                // The chosen camera is gone: use any camera rather than none.
                if (!MISSING_ERRORS.has(err.name)) throw err;
            }
        }
        return this.media.getUserMedia({ video: base, audio: false });
    }

    async _attempt() {
        this.attempts += 1;
        if (!this.media || typeof this.media.getUserMedia !== 'function') {
            this.setState('no-camera');
            return false;
        }
        let stream;
        try {
            stream = await this._getStream(this.getDeviceId());
        } catch (err) {
            if (REFUSED_ERRORS.has(err.name)) {
                this.setState('refused');
            } else if (MISSING_ERRORS.has(err.name)) {
                this.setState('no-camera');
            } else if (BUSY_ERRORS.has(err.name)) {
                this.setState('busy');
            } else {
                this.setState('lost');
            }
            return false;
        }
        this._stopStream();
        this.stream = stream;
        for (const track of stream.getVideoTracks()) {
            track.addEventListener('ended', this._onTrackEnd);
            track.addEventListener('mute', this._onTrackEnd);
        }
        this.video.srcObject = stream;
        try {
            await this.video.play();
        } catch (_err) {
            // Autoplay can refuse a muted stream only in odd setups; the frame loop waits for data.
        }
        this.setState('running');
        return true;
    }

    _lost(track) {
        if (track && this.stream && !this.stream.getVideoTracks().includes(track)) return;
        this._stopStream();
        this.setState('lost');
        this.retry.reset();
    }
}

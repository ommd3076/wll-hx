// Camera lifecycle with auto-reconnect loop
// Handles disconnect/reconnect, device switching, and graceful failure

export const STATE = {
    CONNECTING: 'connecting',
    CONNECTED: 'connected',
    DISCONNECTED: 'disconnected',
    FAILED: 'failed',
};

export class Camera {
    constructor(videoElement, opts = {}) {
        this.video = videoElement;
        this.state = STATE.DISCONNECTED;
        this.stream = null;
        this.retryAttempt = 0;
        this.maxRetries = opts.maxRetries ?? 10;
        this.retryBaseMs = opts.retryBaseMs ?? 1000;
        this.retryMaxMs = opts.retryMaxMs ?? 10000;
        this.preferredDeviceId = opts.preferredDeviceId ?? null;
        this._retryTimer = null;
        this._endedHandler = null;
        this._listeners = new Map();
        this._destroyed = false;
    }

    on(event, fn) {
        if (!this._listeners.has(event)) this._listeners.set(event, []);
        this._listeners.get(event).push(fn);
        return this;
    }

    _emit(event, ...args) {
        const handlers = this._listeners.get(event);
        if (handlers) handlers.forEach(fn => fn(...args));
    }

    async start() {
        if (this._destroyed) return;
        this.state = STATE.CONNECTING;
        this._emit('state', this.state);

        try {
            const constraints = this._buildConstraints();
            this.stream = await navigator.mediaDevices.getUserMedia(constraints);
            this.video.srcObject = this.stream;
            await this.video.play();

            this.state = STATE.CONNECTED;
            this.retryAttempt = 0;
            this._emit('state', this.state);
            this._emit('connect', this.stream);

            // Watch for stream end
            this._endedHandler = () => this._handleDisconnect();
            this.stream.getVideoTracks().forEach(t => {
                t.addEventListener('ended', this._endedHandler);
            });
        } catch (err) {
            this._handleError(err);
        }
    }

    stop() {
        this._destroyed = true;
        this._clearRetry();
        if (this.stream) {
            this.stream.getTracks().forEach(t => t.stop());
            if (this._endedHandler) {
                this.stream.getVideoTracks().forEach(t => {
                    t.removeEventListener('ended', this._endedHandler);
                });
            }
        }
        this.video.srcObject = null;
        this.stream = null;
        this.state = STATE.DISCONNECTED;
        this._emit('state', this.state);
    }

    _buildConstraints() {
        const c = {
            video: {
                width: { ideal: 1280, max: 1280 },
                height: { ideal: 720, max: 720 },
                frameRate: { ideal: 30, max: 30 },
            },
            audio: false,
        };
        if (this.preferredDeviceId) {
            c.video.deviceId = { exact: this.preferredDeviceId };
        }
        return c;
    }

    _handleDisconnect() {
        if (this._destroyed) return;
        this.state = STATE.DISCONNECTED;
        this._emit('state', this.state);
        this._emit('disconnect');
        this._scheduleRetry();
    }

    _handleError(err) {
        if (this._destroyed) return;
        this._emit('error', err);

        if (err.name === 'NotAllowedError') {
            this.state = STATE.FAILED;
            this._emit('state', this.state);
            this._emit('permissionDenied');
            return;
        }

        if (err.name === 'NotFoundError') {
            // Try fallback devices or re-schedule
            this.preferredDeviceId = null; // clear device ID constraint
            this._scheduleRetry();
            return;
        }

        // Other errors: retry
        this._scheduleRetry();
    }

    _scheduleRetry() {
        if (this._destroyed) return;
        if (this.retryAttempt >= this.maxRetries) {
            this.state = STATE.FAILED;
            this._emit('state', this.state);
            this._emit('cameraFailed');
            return;
        }

        const delay = Math.min(
            this.retryBaseMs * Math.pow(2, this.retryAttempt),
            this.retryMaxMs
        );
        this.retryAttempt++;
        this._emit('retryScheduled', this.retryAttempt, delay);

        this._clearRetry();
        this._retryTimer = setTimeout(() => {
            if (!this._destroyed) this.start();
        }, delay);
    }

    _clearRetry() {
        if (this._retryTimer) {
            clearTimeout(this._retryTimer);
            this._retryTimer = null;
        }
    }

    // List available cameras
    static async enumerate() {
        const devices = await navigator.mediaDevices.enumerateDevices();
        return devices.filter(d => d.kind === 'videoinput');
    }

    // Switch camera at runtime
    async switchDevice(deviceId) {
        this.preferredDeviceId = deviceId;
        this.stop();
        this._destroyed = false; // re-enable after stop
        await this.start();
    }
}

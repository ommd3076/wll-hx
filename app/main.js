// wxll.hx page: boots from the server, runs the camera, face and sound inputs, draws the effect,
// and keeps the settings panel in step with the saved settings.

import { ApiError, applyPreset, deletePreset, fetchState, putPreset, putSettings } from './api.js';
import { indexSchema, changedKeys } from './lib/settings.js';
import { createSettingsSync } from './lib/saver.js';
import { backoffDelay } from './lib/retry.js';
import { canvasBacking, fitRect } from './lib/letterbox.js';
import { faceUniforms, meshPoint } from './lib/face-math.js';
import { modulation } from './lib/audio-math.js';
import { cleanPresetName } from './lib/presets.js';
import { statusLines } from './lib/readout.js';
import { loadEffects } from './effects/registry.js';
import { Pipeline, GlUnavailableError } from './gl/pipeline.js';
import { loadShaderSources } from './gl/sources.js';
import { CameraManager } from './camera.js';
import { FaceTracker } from './face.js';
import { Microphone } from './audio.js';
import { createNotices } from './ui/notices.js';
import { mountPanel } from './ui/panel.js';

const $ = (id) => document.getElementById(id);
const els = {
    stage: $('stage'),
    view: $('view'),
    mesh: $('mesh'),
    source: $('source'),
    readout: $('readout'),
    openButton: $('open-panel'),
    closeButton: $('close-panel'),
    panel: $('panel'),
};

const live = {
    camera: 'starting',
    face: 'off',
    audio: 'off',
    contextLost: false,
    effectError: null,
    saveNote: null,
    vendor: 'missing',
    presets: [],
};

const notices = createNotices($('notices'));
let store = null;
let schema = null;
let effects = [];
let effectByName = new Map();
let pipeline = null;
let camera = null;
let face = null;
let mic = null;
let panel = null;
let lastSettings = null;
let rafId = null;
let lastReadoutAt = 0;
let pointerTimer = null;

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadStateForever() {
    for (let attempt = 0; ; attempt += 1) {
        try {
            return await fetchState();
        } catch (_err) {
            notices.set('server', 'Cannot reach the server. Trying again.');
            await sleep(backoffDelay(attempt));
        }
    }
}

function currentEffect() {
    return effectByName.get(store.settings.currentEffect) || effects[0];
}

function refreshNotices() {
    const s = store.settings;
    const cam = live.camera;
    if (cam === 'running') notices.clear('camera');
    else if (cam === 'starting') notices.set('camera', 'Starting the camera.');
    else if (cam === 'no-camera') notices.set('camera', 'No camera found. Still looking.');
    else if (cam === 'refused') {
        notices.set('camera', 'Camera refused. Allow the camera for this page, then press Try again.', {
            label: 'Try again',
            run: () => camera.tryAgain(),
        });
    } else if (cam === 'lost') notices.set('camera', 'Camera lost. Trying again.');

    if (live.contextLost) notices.set('lost', 'Graphics reset. Restoring the picture.');
    else notices.clear('lost');

    if (live.effectError) notices.set('effect', `Effect failed: ${live.effectError}`);
    else notices.clear('effect');

    if (s.faceTracking && live.face === 'off') notices.set('face', 'Face tracking off');
    else notices.clear('face');

    if (s.audioReactive && live.audio === 'off') notices.set('audio', 'Audio off');
    else notices.clear('audio');

    renderStatus();
}

function facts() {
    return {
        camera: live.camera,
        face: live.face,
        audio: live.audio,
        effectLabel: currentEffect().label,
        canvas: { w: els.view.width, h: els.view.height },
        frames: pipeline ? pipeline.frames : 0,
        contextLosses: pipeline ? pipeline.contextLosses : 0,
        webgl: Boolean(pipeline && pipeline.gl),
        revision: store.revision,
        save: live.saveNote,
    };
}

function renderStatus() {
    const lines = statusLines(facts());
    if (panel) panel.renderStatus(lines);
    if (els.readout) {
        els.readout.replaceChildren(...lines.map((line) => {
            const li = document.createElement('li');
            li.textContent = line;
            return li;
        }));
    }
}

function applyReadoutVisibility() {
    els.readout.hidden = !store.settings.showHud;
}

// Side effects of settings that changed, from any source.
function reconcile(prev, next) {
    const changed = changedKeys(prev, next);
    if (changed.includes('cameraDeviceId')) camera.restart();
    if (changed.includes('faceTracking')) {
        if (next.faceTracking) startFace();
        else face.stop();
    }
    if (changed.includes('audioReactive')) {
        if (next.audioReactive) mic.enable();
        else mic.disable();
    }
    if (changed.includes('showHud')) applyReadoutVisibility();
    if (changed.includes('showMesh') && !next.showMesh) clearMesh();
    if (changed.includes('currentEffect')) live.effectError = null;
    if (changed.length > 0) {
        panel.sync(next);
        refreshNotices();
    }
}

function startFace() {
    face.start(live.vendor);
}

function clearMesh() {
    const ctx = els.mesh.getContext('2d');
    ctx.clearRect(0, 0, els.mesh.width, els.mesh.height);
}

function resizeCanvases() {
    const size = canvasBacking(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
    if (els.view.width !== size.w || els.view.height !== size.h) {
        els.view.width = size.w;
        els.view.height = size.h;
        els.mesh.width = size.w;
        els.mesh.height = size.h;
    }
}

function drawMesh(rect, settings) {
    const ctx = els.mesh.getContext('2d');
    ctx.clearRect(0, 0, els.mesh.width, els.mesh.height);
    if (!settings.showMesh || !face.points || !rect) return;
    ctx.fillStyle = '#9b2c1d';
    for (const p of face.points) {
        const q = meshPoint(p, rect, settings.mirror);
        ctx.fillRect(Math.round(q.x) - 1, Math.round(q.y) - 1, 3, 3);
    }
}

function frame(now) {
    rafId = requestAnimationFrame(frame);
    if (!pipeline || !pipeline.gl) return;
    const s = store.settings;
    const video = els.source;
    const aspect = video.videoWidth > 0 ? video.videoWidth / video.videoHeight : 16 / 9;
    const tracked = face.update(video, now, aspect);
    const level = mic.connected ? mic.sample() : 0;
    const mod = modulation({ on: s.audioReactive, connected: mic.connected, reactivity: s.audioReactivity, level });
    const result = pipeline.draw({
        video,
        effect: currentEffect(),
        settings: s,
        mod,
        mirror: s.mirror,
        now,
        face: faceUniforms(tracked, s.mirror),
    });
    if (result.error) {
        if (live.effectError !== result.error) {
            live.effectError = result.error;
            refreshNotices();
        }
    } else if (live.effectError) {
        live.effectError = null;
        refreshNotices();
    }
    drawMesh(result.drawn ? result.rect : null, s);
    if (now - lastReadoutAt > 500) {
        lastReadoutAt = now;
        renderStatus();
    }
}

function startLoop() {
    if (rafId === null) rafId = requestAnimationFrame(frame);
}

function stopLoop() {
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
}

function handleSettingsEvent(event) {
    if (event.type === 'settings') {
        const prev = lastSettings;
        lastSettings = event.settings;
        reconcile(prev, event.settings);
        applyReadoutVisibility();
        return;
    }
    if (event.type !== 'status') return;
    if (event.status === 'saved') {
        live.saveNote = null;
        notices.clear('save');
        notices.clear('conflict');
    } else if (event.status === 'unsaved') {
        live.saveNote = 'Not saved. Trying again.';
        notices.set('save', 'Not saved. Trying again.');
    } else if (event.status === 'rejected') {
        live.saveNote = `Not saved: ${event.message}`;
        notices.set('save', `Not saved: ${event.message}`);
    } else if (event.status === 'conflict') {
        live.saveNote = null;
        notices.set('conflict', 'Settings changed in another window. Showing the newer settings.');
    }
    renderStatus();
}

async function refreshPresets() {
    const state = await fetchState();
    live.presets = state.presets || [];
    panel.renderPresets(live.presets);
    return state;
}

function presetRevision(name) {
    const found = live.presets.find((p) => p.name === name);
    return found ? found.revision : 0;
}

async function adoptServerAfterError(err) {
    if (err instanceof ApiError && err.status === 409 && err.body.settings) {
        store.adoptServer(err.body.revision, err.body.settings);
        notices.set('conflict', 'Settings changed in another window. Showing the newer settings.');
        return true;
    }
    return false;
}

function presetActions() {
    return {
        async savePreset(rawName, message) {
            const name = cleanPresetName(rawName);
            if (!name) {
                message.textContent = 'Use 1 to 40 letters, digits, spaces, dashes or underscores.';
                return;
            }
            try {
                await store.flushNow();
                await putPreset(name, presetRevision(name), store.settings);
                await refreshPresets();
                message.textContent = `Saved preset ${name}.`;
            } catch (err) {
                if (err instanceof ApiError && err.status === 409) {
                    await refreshPresets();
                    message.textContent = `Preset ${name} changed in another window. The list is up to date; try again.`;
                } else {
                    message.textContent = `Preset not saved: ${err.message}`;
                }
            }
        },
        async applyPreset(name, message) {
            try {
                await store.flushNow();
                const result = await applyPreset(name, store.revision);
                store.adoptServer(result.revision, result.settings);
                message.textContent = `Applied preset ${name}.`;
            } catch (err) {
                if (await adoptServerAfterError(err)) {
                    message.textContent = 'Settings changed in another window. Showing the newer settings.';
                } else {
                    message.textContent = `Preset not applied: ${err.message}`;
                }
            }
        },
        async deletePreset(name, revision, message) {
            try {
                await deletePreset(name, revision);
                await refreshPresets();
                message.textContent = `Deleted preset ${name}.`;
            } catch (err) {
                if (err instanceof ApiError && err.status === 409) {
                    await refreshPresets();
                    message.textContent = `Preset ${name} changed in another window. The list is up to date.`;
                } else {
                    message.textContent = `Preset not deleted: ${err.message}`;
                }
            }
        },
    };
}

async function refreshDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
        const all = await navigator.mediaDevices.enumerateDevices();
        panel.renderDevices(all.filter((d) => d.kind === 'videoinput'));
        panel.sync(store.settings);
    } catch (_err) {
        // Device names are optional; the select keeps "Any camera".
    }
}

function wireInput() {
    document.addEventListener('keydown', (event) => {
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
        // Escape works everywhere, also while a control in the panel has focus.
        if (event.key === 'Escape') {
            if (panel.isOpen()) panel.close();
            else panel.open(els.openButton);
            event.preventDefault();
            return;
        }
        const t = event.target;
        const inField = t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName));
        if (inField) return;
        if (mic) mic.resumeOnGesture();
        const s = store.settings;
        if (event.key === 'h' || event.key === 'H') {
            store.update({ showHud: !s.showHud });
        } else if (event.key === 'm' || event.key === 'M') {
            store.update({ showMesh: !s.showMesh });
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            const names = schema.get('currentEffect').options;
            const i = names.indexOf(s.currentEffect);
            const step = event.key === 'ArrowRight' ? 1 : -1;
            store.update({ currentEffect: names[(i + step + names.length) % names.length] });
            event.preventDefault();
        }
    });

    document.addEventListener('keydown', (event) => panel.trapTab(event));

    els.openButton.addEventListener('click', () => panel.open(els.openButton));
    els.closeButton.addEventListener('click', () => panel.close());

    const reveal = () => {
        els.stage.classList.add('pointer-active');
        if (pointerTimer !== null) clearTimeout(pointerTimer);
        pointerTimer = setTimeout(() => els.stage.classList.remove('pointer-active'), 3000);
    };
    document.addEventListener('pointermove', reveal);
    document.addEventListener('pointerdown', () => {
        reveal();
        if (mic) mic.resumeOnGesture();
    });

    const sendPending = () => {
        if (store) store.flushOnClose();
    };
    window.addEventListener('pagehide', sendPending);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            sendPending();
            stopLoop();
        } else {
            startLoop();
        }
    });

    window.addEventListener('resize', resizeCanvases);
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
        navigator.mediaDevices.addEventListener('devicechange', refreshDevices);
    }
}

function exposeReadOnlyState() {
    const view = Object.freeze({
        get camera() { return live.camera; },
        get effect() { return store ? store.settings.currentEffect : null; },
        get face() { return live.face; },
        get audio() { return live.audio; },
        get vendor() { return live.vendor; },
        get webgl() { return Boolean(pipeline && pipeline.gl); },
        get contextLosses() { return pipeline ? pipeline.contextLosses : 0; },
        get framesDrawn() { return pipeline ? pipeline.frames : 0; },
        get revision() { return store ? store.revision : null; },
        get notices() { return notices.texts(); },
        get effectError() { return live.effectError; },
        get canvas() { return { w: els.view.width, h: els.view.height }; },
    });
    Object.defineProperty(window, '__wxll', { value: view, writable: false, configurable: false, enumerable: false });
}

async function boot() {
    const state = await loadStateForever();
    live.vendor = (state.vendor && state.vendor.status) || 'missing';
    live.presets = state.presets || [];
    schema = indexSchema(state.schema);

    effects = await loadEffects();
    effectByName = new Map(effects.map((e) => [e.name, e]));
    const effectNames = schema.get('currentEffect').options;
    for (const name of effectNames) {
        if (!effectByName.has(name)) throw new Error(`no module for effect ${name}`);
    }
    for (const e of effects) {
        for (const c of e.controls) {
            if (!schema.has(c.key)) throw new Error(`effect ${e.name} uses unknown setting ${c.key}`);
        }
    }

    store = createSettingsSync({
        map: schema,
        initial: { revision: state.revision, settings: state.settings },
        // Every save may outlive the page, so closing during a save loses nothing.
        send: (revision, settings) => putSettings(revision, settings, { keepalive: true }),
    });
    lastSettings = store.settings;
    store.onEvent(handleSettingsEvent);

    panel = mountPanel({
        root: els.panel,
        schema,
        effects,
        actions: {
            update: (patch) => store.update(patch),
            ...presetActions(),
        },
    });
    panel.sync(store.settings);
    panel.renderPresets(live.presets);
    applyReadoutVisibility();

    const sources = await loadShaderSources(effects);
    pipeline = new Pipeline(els.view, {
        onContextLost() {
            live.contextLost = true;
            refreshNotices();
        },
        onContextRestored() {
            live.contextLost = false;
            refreshNotices();
        },
        onFatal(err) {
            live.effectError = err.message;
            refreshNotices();
        },
    });
    pipeline.setSources(sources);
    resizeCanvases();
    try {
        pipeline.init();
    } catch (err) {
        if (!(err instanceof GlUnavailableError)) throw err;
        pipeline = { gl: null, frames: 0, contextLosses: 0, draw: () => ({ drawn: false }) };
        notices.set('webgl', 'WebGL is not available on this device.');
    }

    camera = new CameraManager({
        video: els.source,
        getDeviceId: () => store.settings.cameraDeviceId,
        onState(s) {
            live.camera = s;
            refreshNotices();
        },
    });

    face = new FaceTracker({
        onState(s) {
            live.face = s;
            refreshNotices();
        },
    });

    mic = new Microphone({
        onState(s) {
            live.audio = s;
            refreshNotices();
        },
    });

    wireInput();
    exposeReadOnlyState();
    camera.start();
    if (store.settings.faceTracking) startFace();
    if (store.settings.audioReactive) mic.enable();
    refreshNotices();
    refreshDevices();
    startLoop();
}

boot().catch((err) => {
    notices.set('server', `The page could not start: ${err.message}`);
    console.error('[wxll.hx]', err);
});

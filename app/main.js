// wxll.hx page: boots from the server, runs the camera, face and sound inputs, draws the effect,
// and keeps the settings panel in step with the saved settings.

import { ApiError, applyPreset, deletePreset, fetchState, putPreset, putSettings } from './api.js';
import { indexSchema, changedKeys } from './lib/settings.js';
import { createSettingsSync } from './lib/saver.js';
import { backoffDelay } from './lib/retry.js';
import { canvasBacking, fitRect } from './lib/letterbox.js';
import { faceUniforms, meshPoint } from './lib/face-math.js';
import { cornersFromHands, HAND_CONNECTIONS, QuadHold, smoothQuad, toDisplayQuad } from './lib/hand-window.js';
import { modulation } from './lib/audio-math.js';
import { cleanPresetName } from './lib/presets.js';
import { statusLines } from './lib/readout.js';
import { loadEffects } from './effects/registry.js';
import { Pipeline, GlUnavailableError } from './gl/pipeline.js';
import { loadShaderSources } from './gl/sources.js';
import { CameraManager } from './camera.js';
import { FaceTracker } from './face.js';
import { HandTracker } from './hands.js';
import { Microphone } from './audio.js';
import { createNotices } from './ui/notices.js';
import { mountPanel } from './ui/panel.js';
import { createGate, createHint } from './ui/gate.js';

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
    camera: 'idle',
    graphics: true,
    face: 'off',
    hands: 'off',
    audio: 'off',
    contextLost: false,
    effectError: null,
    saveNote: null,
    vendor: 'missing',
    presets: [],
};

const notices = createNotices($('notices'));
const gate = createGate($('gate'), {
    onStart: () => startCamera(),
    onTryAgain: () => camera.tryAgain(),
    onReload: () => location.reload(),
});
const hint = createHint($('hint'));
let store = null;
let schema = null;
let effects = [];
let effectByName = new Map();
let pipeline = null;
let camera = null;
let face = null;
let hands = null;
const quadHold = new QuadHold();
let shape = null;
let handPoints = null;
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
    // Refusals, a missing camera, a busy camera and a missing graphics card have their own cards.
    if (cam === 'running') notices.clear('camera');
    else if (cam === 'starting') notices.set('camera', 'Starting the camera.');
    else if (cam === 'lost') notices.set('camera', 'Camera lost. Trying again.');
    else notices.clear('camera');

    if (live.contextLost) notices.set('lost', 'Graphics reset. Restoring the picture.');
    else notices.clear('lost');

    if (live.effectError) notices.set('effect', `Effect failed: ${live.effectError}`);
    else notices.clear('effect');

    if (s.faceTracking && live.face === 'off') notices.set('face', 'Face tracking off');
    else notices.clear('face');

    if (live.hands === 'missing') notices.set('hands', 'Hand window off: the hand model is missing or changed. Run scripts/fetch_vendor.py.');
    else notices.clear('hands');

    if (s.audioReactive && live.audio === 'off') notices.set('audio', 'Audio off');
    else notices.clear('audio');

    refreshGate();
    renderStatus();
}

// Chooses the one start or error card to show. Graphics comes first: nothing works without it.
function refreshGate() {
    let card = null;
    if (!live.graphics) card = 'graphics';
    else if (live.camera === 'idle') card = 'start';
    else if (live.camera === 'refused') card = 'refused';
    else if (live.camera === 'no-camera') card = 'no-camera';
    else if (live.camera === 'busy') card = 'busy';
    gate.show(card);
    els.stage.classList.toggle('gate-open', card !== null);
}

function startCamera() {
    camera.start();
}

// True when the browser already has permission, so the picture can start without a button.
async function cameraPermitted() {
    try {
        const status = await navigator.permissions.query({ name: 'camera' });
        return status.state === 'granted';
    } catch (_err) {
        return false;
    }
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
    if (!settings.showMesh || !face.points || !rect) return;
    ctx.fillStyle = '#9b2c1d';
    for (const p of face.points) {
        const q = meshPoint(p, rect, settings.mirror);
        ctx.fillRect(Math.round(q.x) - 1, Math.round(q.y) - 1, 3, 3);
    }
}

// Thin white lines between the window corners, a thin green hand skeleton and small red dots.
function drawHandLines(rect, settings) {
    const ctx = els.mesh.getContext('2d');
    if (!settings.handLines || !rect) return;
    if (shape) {
        const corners = shape.map((p) => meshPoint(p, rect, settings.mirror));
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        corners.forEach((c, i) => (i === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y)));
        ctx.closePath();
        ctx.stroke();
    }
    if (!handPoints) return;
    ctx.strokeStyle = 'rgba(80, 220, 120, 0.8)';
    ctx.lineWidth = 1;
    for (const hand of handPoints) {
        ctx.beginPath();
        for (const [a, b] of HAND_CONNECTIONS) {
            if (!hand[a] || !hand[b]) continue;
            const p = meshPoint(hand[a], rect, settings.mirror);
            const q = meshPoint(hand[b], rect, settings.mirror);
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
        }
        ctx.stroke();
        ctx.fillStyle = '#e5484d';
        for (const point of hand) {
            const q = meshPoint(point, rect, settings.mirror);
            ctx.beginPath();
            ctx.arc(q.x, q.y, 1.6, 0, Math.PI * 2);
            ctx.fill();
        }
    }
}

// Works out the window for this frame: hands seen now, held for 300 ms, lightly smoothed.
function updateWindow(video, now, s) {
    const seen = hands ? hands.update(video, now) : null;
    handPoints = seen && seen.length > 0 ? seen : null;
    const raw = seen && seen.length >= 2 ? cornersFromHands(seen[0], seen[1]) : null;
    const held = quadHold.update(raw, now);
    shape = held ? smoothQuad(shape, held, 0.6) : null;
    if (s.effectArea === 'full') return { mode: 0, quad: null };
    if (!shape) return { mode: 2, quad: null };
    return { mode: 1, quad: toDisplayQuad(shape, s.mirror) };
}

function frame(now) {
    rafId = requestAnimationFrame(frame);
    if (!pipeline || !pipeline.gl) return;
    const s = store.settings;
    const video = els.source;
    const aspect = video.videoWidth > 0 ? video.videoWidth / video.videoHeight : 16 / 9;
    const tracked = face.update(video, now, aspect);
    const mask = updateWindow(video, now, s);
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
        mask,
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
    const ctx = els.mesh.getContext('2d');
    ctx.clearRect(0, 0, els.mesh.width, els.mesh.height);
    const rect = result.drawn ? result.rect : null;
    drawMesh(rect, s);
    drawHandLines(rect, s);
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
        get card() { return gate.current(); },
    });
    Object.defineProperty(window, '__wxll', { value: view, writable: false, configurable: false, enumerable: false });
    // Test hook for hand points. Takes two hands of 21 {x, y} landmarks (picture space, 0 to 1),
    // or null to go back to the camera. Used only by the browser tests.
    Object.defineProperty(window, '__wxllTestHookSetHandPoints', {
        value: (value) => hands.setTestHands(value),
        writable: false,
        configurable: false,
        enumerable: false,
    });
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
        live.graphics = false;
    }

    camera = new CameraManager({
        video: els.source,
        getDeviceId: () => store.settings.cameraDeviceId,
        onState(s) {
            live.camera = s;
            if (s === 'running') hint.showOnce();
            refreshNotices();
        },
    });

    face = new FaceTracker({
        onState(s) {
            live.face = s;
            refreshNotices();
        },
    });

    hands = new HandTracker({
        onState(s) {
            live.hands = s;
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
    if (await cameraPermitted()) startCamera();
    if (store.settings.faceTracking) startFace();
    hands.start(state.vendor);
    if (store.settings.audioReactive) mic.enable();
    refreshNotices();
    refreshDevices();
    startLoop();
}

boot().catch((err) => {
    notices.set('server', `The page could not start: ${err.message}`);
    console.error('[wxll.hx]', err);
});

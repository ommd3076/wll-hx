// Plain-words status lines for the readout (H) and the panel's status list.

export const CAMERA_WORDS = {
    idle: 'Camera not started.',
    starting: 'Camera starting.',
    running: 'Camera running.',
    'no-camera': 'No camera found.',
    refused: 'Camera refused.',
    busy: 'Camera in use by another app.',
    lost: 'Camera lost. Trying again.',
};

export const FACE_WORDS = {
    starting: 'Face tracking starting.',
    on: 'Face tracking on.',
    off: 'Face tracking off.',
};

export const AUDIO_WORDS = {
    starting: 'Audio starting.',
    on: 'Audio on.',
    off: 'Audio off.',
};

// facts: { camera, face, audio, effectLabel, canvas: {w,h}, frames, contextLosses, webgl, revision, save }
export function statusLines(facts) {
    const lines = [
        CAMERA_WORDS[facts.camera] || 'Camera unknown.',
        FACE_WORDS[facts.face] || 'Face tracking off.',
        AUDIO_WORDS[facts.audio] || 'Audio off.',
        `Effect: ${facts.effectLabel}.`,
        facts.webgl ? 'Graphics ready.' : 'WebGL is not available on this device.',
        `Canvas ${facts.canvas.w} by ${facts.canvas.h}.`,
        `Frames drawn: ${facts.frames}.`,
        `Graphics resets: ${facts.contextLosses}.`,
        `Settings revision ${facts.revision}.`,
    ];
    if (facts.save) lines.push(facts.save);
    return lines;
}

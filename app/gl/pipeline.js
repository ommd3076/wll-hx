// WebGL pipeline: video upload, luminance pass, effect pass inside the letterbox rectangle.
// Context loss is prevented from being final: on restore every buffer, texture and program is
// rebuilt from the shader text already in memory.

import { fitRect } from '../lib/letterbox.js';

export class GlUnavailableError extends Error {}

// x, y, u, v for each of the four strip corners.
const QUAD = new Float32Array([
    -1, -1, 0, 0,
    1, -1, 1, 0,
    -1, 1, 0, 1,
    1, 1, 1, 1,
]);
const STRIDE = 16;

// Appended to every effect program. The effect's own main() is renamed to wxllEffectMain (see
// _effectEntry), then this main() keeps the effect only inside the hand window and draws the plain
// camera picture outside it. u_maskMode: 0 = whole picture is the effect (effectArea full),
// 1 = window with a shape (exact edge test on display coordinates), 2 = window without a shape,
// so the camera picture is shown everywhere.
const WINDOW_TAIL = `
#undef main
uniform float u_maskMode;
uniform vec2 u_q0;
uniform vec2 u_q1;
uniform vec2 u_q2;
uniform vec2 u_q3;

float wxllCross(vec2 a, vec2 b, vec2 p) {
    return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

bool wxllInside(vec2 p) {
    float c0 = wxllCross(u_q0, u_q1, p);
    float c1 = wxllCross(u_q1, u_q2, p);
    float c2 = wxllCross(u_q2, u_q3, p);
    float c3 = wxllCross(u_q3, u_q0, p);
    bool pos = c0 > 0.0 || c1 > 0.0 || c2 > 0.0 || c3 > 0.0;
    bool neg = c0 < 0.0 || c1 < 0.0 || c2 < 0.0 || c3 < 0.0;
    return !(pos && neg);
}

void main() {
    wxllEffectMain();
    if (u_maskMode > 0.5) {
        bool inside = u_maskMode < 1.5 && wxllInside(v_texCoord);
        if (!inside) gl_FragColor = texture2D(u_image, sourceUv());
    }
}
`;
const MAX_ERROR_LENGTH = 400;

function shortError(text) {
    const clean = String(text || 'unknown error').trim();
    return clean.length > MAX_ERROR_LENGTH ? `${clean.slice(0, MAX_ERROR_LENGTH)}...` : clean;
}

export class Pipeline {
    constructor(canvas, hooks = {}) {
        this.canvas = canvas;
        this.hooks = {
            onContextLost() {},
            onContextRestored() {},
            onFatal() {},
            ...hooks,
        };
        this.gl = null;
        this.lost = false;
        this.sources = null;
        this.programs = new Map();
        this.frames = 0;
        this.contextLosses = 0;
        this.lumaSize = { w: 0, h: 0 };
        this.lumaProgram = null;
        this.quadBuffer = null;
        this.videoTex = null;
        this.lumaTex = null;
        this.lumaFbo = null;
        this._onLost = (event) => this._handleLost(event);
        this._onRestored = () => this._handleRestored();
        canvas.addEventListener('webglcontextlost', this._onLost);
        canvas.addEventListener('webglcontextrestored', this._onRestored);
    }

    // sources: { vertex, luma, common, effects: Map(name -> fragment text), errors: Map(name -> reason) }
    setSources(sources) {
        this.sources = sources;
        this.programs.clear();
    }

    init() {
        const gl = this.canvas.getContext('webgl', {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: false,
            premultipliedAlpha: false,
            preserveDrawingBuffer: false,
        });
        if (!gl) throw new GlUnavailableError('WebGL is not available on this device.');
        this.gl = gl;
        this._allocate();
    }

    _allocate() {
        const gl = this.gl;
        this.programs.clear();
        this.lumaSize = { w: 0, h: 0 };
        this.quadBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW);
        this.videoTex = this._texture();
        this.lumaTex = this._texture();
        this.lumaFbo = gl.createFramebuffer();
        if (!this.sources) throw new Error('shader sources are not loaded');
        this.lumaProgram = this._link(this.sources.vertex, this.sources.luma);
        gl.useProgram(this.lumaProgram.program);
        gl.uniform1i(this._loc(this.lumaProgram, 'u_image'), 0);
    }

    _texture() {
        const gl = this.gl;
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return tex;
    }

    _compile(type, text) {
        const gl = this.gl;
        const shader = gl.createShader(type);
        gl.shaderSource(shader, text);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            const log = gl.getShaderInfoLog(shader);
            gl.deleteShader(shader);
            throw new Error(shortError(log));
        }
        return shader;
    }

    _link(vertexText, fragmentText) {
        const gl = this.gl;
        const vs = this._compile(gl.VERTEX_SHADER, vertexText);
        const fs = this._compile(gl.FRAGMENT_SHADER, fragmentText);
        const program = gl.createProgram();
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.bindAttribLocation(program, 0, 'a_position');
        gl.bindAttribLocation(program, 1, 'a_texCoord');
        gl.linkProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            const log = gl.getProgramInfoLog(program);
            gl.deleteProgram(program);
            throw new Error(shortError(log));
        }
        const entry = { program, uniforms: new Map() };
        gl.useProgram(program);
        gl.uniform1i(this._loc(entry, 'u_image'), 0);
        gl.uniform1i(this._loc(entry, 'u_luminance'), 1);
        return entry;
    }

    _loc(entry, name) {
        if (!entry.uniforms.has(name)) {
            entry.uniforms.set(name, this.gl.getUniformLocation(entry.program, name));
        }
        return entry.uniforms.get(name);
    }

    _set(entry, name, value) {
        const gl = this.gl;
        const loc = this._loc(entry, name);
        if (loc === null) return;
        if (typeof value === 'number') {
            gl.uniform1f(loc, value);
        } else if (value.length === 2) {
            gl.uniform2f(loc, value[0], value[1]);
        } else if (value.length === 3) {
            gl.uniform3f(loc, value[0], value[1], value[2]);
        } else {
            throw new Error(`uniform ${name} has an unsupported value`);
        }
    }

    _effectEntry(effect) {
        if (this.programs.has(effect.name)) return this.programs.get(effect.name);
        let entry;
        try {
            const text = this.sources && this.sources.effects.get(effect.name);
            if (!text) {
                const reason = this.sources && this.sources.errors.get(effect.name);
                throw new Error(reason || `the shader for ${effect.name} is not loaded`);
            }
            entry = this._link(
                this.sources.vertex,
                `${this.sources.common}\n#define main wxllEffectMain\n${text}\n${WINDOW_TAIL}`,
            );
        } catch (err) {
            entry = { error: shortError(err.message) };
        }
        this.programs.set(effect.name, entry);
        return entry;
    }

    _ensureLuma(w, h) {
        const gl = this.gl;
        if (this.lumaSize.w === w && this.lumaSize.h === h) return;
        gl.bindTexture(gl.TEXTURE_2D, this.lumaTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.lumaFbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.lumaTex, 0);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error('luminance buffer is incomplete');
        this.lumaSize = { w, h };
    }

    _clear(rgb) {
        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.clearColor(rgb[0], rgb[1], rgb[2], 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
    }

    _bindQuad(entry) {
        const gl = this.gl;
        gl.useProgram(entry.program);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
        gl.enableVertexAttribArray(0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, STRIDE, 0);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE, 8);
    }

    // frame: { video, effect, settings, mod, face (uniform values), mirror, now }
    // Returns { drawn, error } and never throws for a shader problem.
    draw(frame) {
        const gl = this.gl;
        if (!gl || this.lost) return { drawn: false, error: null };
        const { video, effect, settings } = frame;
        const W = this.canvas.width;
        const H = this.canvas.height;
        const ready = video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
        if (!ready) {
            this._clear(settings.paperColor);
            return { drawn: false, error: null };
        }
        const fw = video.videoWidth;
        const fh = video.videoHeight;

        this._ensureLuma(fw, fh);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

        gl.bindFramebuffer(gl.FRAMEBUFFER, this.lumaFbo);
        gl.viewport(0, 0, fw, fh);
        this._bindQuad(this.lumaProgram);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        this._clear([0, 0, 0]);
        const entry = this._effectEntry(effect);
        if (entry.error) {
            this._clear(settings.paperColor);
            return { drawn: false, error: entry.error };
        }

        const rect = fitRect(fw, fh, W, H);
        gl.viewport(rect.x, H - rect.y - rect.h, rect.w, rect.h);
        this._bindQuad(entry);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.lumaTex);

        this._set(entry, 'u_resolution', [rect.w, rect.h]);
        this._set(entry, 'u_time', (frame.now || 0) / 1000);
        this._set(entry, 'u_mirror', frame.mirror ? 1 : 0);
        this._set(entry, 'u_aspect', fw / fh);
        this._set(entry, 'u_faceCenter', frame.face.center);
        this._set(entry, 'u_faceRadius', frame.face.radius);
        this._set(entry, 'u_faceConfidence', frame.face.confidence);
        this._set(entry, 'u_faceDetail', settings.faceDetail);
        const mask = frame.mask || { mode: 0, quad: null };
        this._set(entry, 'u_maskMode', mask.mode);
        if (mask.quad) {
            for (let i = 0; i < 4; i += 1) {
                this._set(entry, `u_q${i}`, [mask.quad[i].x, mask.quad[i].y]);
            }
        }
        const own = effect.uniforms(settings, frame.mod || 0);
        for (const name of Object.keys(own)) this._set(entry, name, own[name]);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        this.frames += 1;
        return { drawn: true, error: null, rect };
    }

    _handleLost(event) {
        event.preventDefault();
        this.lost = true;
        this.contextLosses += 1;
        this.hooks.onContextLost();
    }

    _handleRestored() {
        try {
            this.lost = false;
            this._allocate();
            this.hooks.onContextRestored();
        } catch (err) {
            this.hooks.onFatal(err);
        }
    }
}

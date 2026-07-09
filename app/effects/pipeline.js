// WebGL pipeline — two-pass effect rendering
// Pass 1: Luminance extraction → FBO texture
// Pass 2: Effect shader → screen (or FBO)
// Handles GL context creation, shader compilation, FBO management

import { loadShaderSrc } from './shaderLoader.js';

const VERT_SRC_PATH = 'shaders/quad.vert.glsl';
const LUMA_SRC_PATH = 'shaders/luma.frag.glsl';

export class Pipeline {
    constructor(canvas, registry) {
        this.canvas = canvas;
        this.registry = registry;
        this.gl = null;
        this.width = 0;
        this.height = 0;

        // GL resources
        this._programs = new Map();      // name → WebGLProgram
        this._lumaProgram = null;
        this._quadVao = null;
        this._quadBuffer = null;

        // FBOs
        this._lumaFbo = null;
        this._lumaTex = null;

        // Uniform locations (cached)
        this._lumaUniforms = {};
        this._effectUniforms = new Map(); // name → {loc map}

        // Video texture
        this._videoTex = null;
        this._landmarkTex = null;

        // State
        this._ready = false;
        this._currentEffect = null;
    }

    async init() {
        const gl = this.canvas.getContext('webgl', {
            alpha: false,
            antialias: false,
            premultipliedAlpha: false,
            preserveDrawingBuffer: false,
        });
        if (!gl) {
            console.error('WebGL not available');
            return false;
        }
        this.gl = gl;
        this.width = this.canvas.width;
        this.height = this.canvas.height;

        // Compile shared vertex + luma shader
        const vertSrc = await loadShaderSrc(VERT_SRC_PATH);
        this._lumaProgram = this._compileProgram(vertSrc, await loadShaderSrc(LUMA_SRC_PATH));
        if (!this._lumaProgram) return false;

        // Pre-compile all effect shaders
        for (const entry of this.registry.list()) {
            const effect = this.registry.get(entry.name);
            const prog = this._compileProgram(vertSrc, effect.fragSrc);
            if (prog) {
                this._programs.set(entry.name, prog);
            }
        }

        // Setup quad geometry
        this._initQuad();

        // Create FBOs
        this._createFBOs();

        // Create video texture (will be sized on first frame)
        this._videoTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this._videoTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        // Landmark texture (468×1 RGBA)
        this._landmarkTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this._landmarkTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        // Cache luma uniform locations
        const lumaGl = this.gl;
        this._lumaUniforms = {
            u_image: gl.getUniformLocation(this._lumaProgram, 'u_image'),
            u_resolution: gl.getUniformLocation(this._lumaProgram, 'u_resolution'),
        };

        this._ready = true;
        return true;
    }

    setEffect(name) {
        this._currentEffect = name;
    }

    process(video, landmarks, params, audioBands) {
        if (!this._ready) return;
        const gl = this.gl;

        gl.viewport(0, 0, this.width, this.height);
        gl.disable(gl.BLEND);
        gl.disable(gl.DEPTH_TEST);

        // 1. Upload video frame to texture
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this._videoTex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, video);

        // 2. Upload landmarks to texture (if available)
        this._uploadLandmarks(landmarks);

        // 3. Pass 1: Luminance extraction
        gl.bindFramebuffer(gl.FRAMEBUFFER, this._lumaFbo);
        gl.useProgram(this._lumaProgram);
        gl.uniform1i(this._lumaUniforms.u_image, 0);
        gl.uniform2f(this._lumaUniforms.u_resolution, this.width, this.height);
        this._drawQuad();

        // 4. Pass 2: Effect
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        const effectName = this._currentEffect || this.registry.current;
        const program = this._programs.get(effectName);
        if (!program) return;

        gl.useProgram(program);
        const locs = this._getEffectUniforms(effectName, program);

        // Bind textures
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this._videoTex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this._lumaTex);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this._landmarkTex);

        // Set common uniforms
        gl.uniform1i(locs.u_image, 0);
        gl.uniform1i(locs.u_luminance, 1);
        gl.uniform1i(locs.u_landmarks, 2);
        gl.uniform2f(locs.u_resolution, this.width, this.height);
        gl.uniform1f(locs.u_time, performance.now() / 1000);
        gl.uniform1i(locs.u_landmarkCount, landmarks ? landmarks.length : 0);

        // Mirror uniform
        gl.uniform1f(locs.u_mirror, params.mirror ? 1.0 : 0.0);

        // Effect-specific params (mapped by uniform name)
        this._setEffectParams(this.gl, locs, params, effectName);

        // Audio bands
        if (audioBands && locs.u_audio) {
            gl.uniform1fv(locs.u_audio, audioBands);
        }

        this._drawQuad();
    }

    resize(w, h) {
        this.width = w;
        this.height = h;
        this.canvas.width = w;
        this.canvas.height = h;
        if (this.gl) {
            this.gl.viewport(0, 0, w, h);
            this._createFBOs();
        }
    }

    dispose() {
        const gl = this.gl;
        if (!gl) return;

        for (const prog of this._programs.values()) {
            gl.deleteProgram(prog);
        }
        gl.deleteProgram(this._lumaProgram);
        gl.deleteBuffer(this._quadBuffer);
        gl.deleteFramebuffer(this._lumaFbo);
        gl.deleteTexture(this._lumaTex);
        gl.deleteTexture(this._videoTex);
        gl.deleteTexture(this._landmarkTex);
        this._ready = false;
    }

    // --- Private helpers ---

    _initQuad() {
        const gl = this.gl;
        // Fullscreen quad: pos (x,y), texcoord (u,v) — interleaved
        const vertices = new Float32Array([
            -1, -1,  0,  0,
             1, -1,  1,  0,
            -1,  1,  0,  1,
             1,  1,  1,  1,
        ]);

        this._quadBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this._quadBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

        // Position attribute (location 0)
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);

        // TexCoord attribute (location 1)
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    }

    _compileProgram(vertSrc, fragSrc) {
        const gl = this.gl;
        const vert = gl.createShader(gl.VERTEX_SHADER);
        gl.shaderSource(vert, vertSrc);
        gl.compileShader(vert);
        if (!gl.getShaderParameter(vert, gl.COMPILE_STATUS)) {
            console.error('Vertex shader compile error:', gl.getShaderInfoLog(vert));
            gl.deleteShader(vert);
            return null;
        }

        const frag = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(frag, fragSrc);
        gl.compileShader(frag);
        if (!gl.getShaderParameter(frag, gl.COMPILE_STATUS)) {
            console.error('Fragment shader compile error:', gl.getShaderInfoLog(frag));
            gl.deleteShader(vert);
            gl.deleteShader(frag);
            return null;
        }

        const prog = gl.createProgram();

        // Bind attribute locations BEFORE linking
        gl.bindAttribLocation(prog, 0, 'a_position');
        gl.bindAttribLocation(prog, 1, 'a_texCoord');

        gl.attachShader(prog, vert);
        gl.attachShader(prog, frag);
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            console.error('Program link error:', gl.getProgramInfoLog(prog));
            gl.deleteProgram(prog);
            gl.deleteShader(vert);
            gl.deleteShader(frag);
            return null;
        }

        gl.deleteShader(vert);
        gl.deleteShader(frag);
        return prog;
    }

    _createFBOs() {
        const gl = this.gl;

        // Delete old
        if (this._lumaFbo) gl.deleteFramebuffer(this._lumaFbo);
        if (this._lumaTex) gl.deleteTexture(this._lumaTex);

        // Luminance FBO — must use RGBA (LUMINANCE not renderable on most GPUs)
        this._lumaTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this._lumaTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.width, this.height,
                      0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        this._lumaFbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, this._lumaFbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._lumaTex, 0);

        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
            console.warn('FBO incomplete:', status);
        }

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    _uploadLandmarks(landmarks) {
        const gl = this.gl;
        const count = landmarks ? landmarks.length : 0;
        const data = new Float32Array(468 * 4); // max 468 × RGBA

        for (let i = 0; i < count && i < 468; i++) {
            data[i * 4] = landmarks[i].x;
            data[i * 4 + 1] = landmarks[i].y;
            data[i * 4 + 2] = landmarks[i].z || 0;
            data[i * 4 + 3] = 1.0; // confidence
        }

        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this._landmarkTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 468, 1, 0,
                      gl.RGBA, gl.FLOAT, data);
    }

    _drawQuad() {
        const gl = this.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this._quadBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    _getEffectUniforms(name, program) {
        if (this._effectUniforms.has(name)) {
            return this._effectUniforms.get(name);
        }

        const gl = this.gl;
        const locs = {
            u_image: gl.getUniformLocation(program, 'u_image'),
            u_luminance: gl.getUniformLocation(program, 'u_luminance'),
            u_landmarks: gl.getUniformLocation(program, 'u_landmarks'),
            u_resolution: gl.getUniformLocation(program, 'u_resolution'),
            u_time: gl.getUniformLocation(program, 'u_time'),
            u_mirror: gl.getUniformLocation(program, 'u_mirror'),
            u_landmarkCount: gl.getUniformLocation(program, 'u_landmarkCount'),
            u_audio: gl.getUniformLocation(program, 'u_audio'),
            // Effect-specific
            u_dotSize: gl.getUniformLocation(program, 'u_dotSize'),
            u_density: gl.getUniformLocation(program, 'u_density'),
            u_inkColor: gl.getUniformLocation(program, 'u_inkColor'),
            u_paperColor: gl.getUniformLocation(program, 'u_paperColor'),
            u_ink1Color: gl.getUniformLocation(program, 'u_ink1Color'),
            u_ink2Color: gl.getUniformLocation(program, 'u_ink2Color'),
            u_angleOffset: gl.getUniformLocation(program, 'u_angleOffset'),
            u_exposure: gl.getUniformLocation(program, 'u_exposure'),
            u_contrast: gl.getUniformLocation(program, 'u_contrast'),
            u_vignetteStrength: gl.getUniformLocation(program, 'u_vignetteStrength'),
            u_grainAmount: gl.getUniformLocation(program, 'u_grainAmount'),
            u_toneColor: gl.getUniformLocation(program, 'u_toneColor'),
        };
        this._effectUniforms.set(name, locs);
        return locs;
    }

    _setEffectParams(gl, locs, params, effectName) {
        // Common params mapped by name — only set if uniform exists (non-null)
        const set1f = (loc, val) => { if (loc !== null) gl.uniform1f(loc, val); };
        const set3f = (loc, r, g, b) => { if (loc !== null) gl.uniform3f(loc, r, g, b); };

        set1f(locs.u_dotSize, params.dotSize);
        set1f(locs.u_density, params.density);

        if (params.inkColor) set3f(locs.u_inkColor, ...params.inkColor);
        if (params.paperColor) set3f(locs.u_paperColor, ...params.paperColor);

        if (params.ink1Color) set3f(locs.u_ink1Color, ...params.ink1Color);
        if (params.ink2Color) set3f(locs.u_ink2Color, ...params.ink2Color);
        set1f(locs.u_angleOffset, params.angleOffset);

        set1f(locs.u_exposure, params.exposure);
        set1f(locs.u_contrast, params.contrast);
        set1f(locs.u_vignetteStrength, params.vignetteStrength);
        set1f(locs.u_grainAmount, params.grainAmount);
        if (params.toneColor) set3f(locs.u_toneColor, ...params.toneColor);
    }
}

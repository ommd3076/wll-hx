// Shared by every effect. The pipeline puts this text in front of the effect's own shader.
// Uniform names listed here are the page's shared ones; each effect declares its own in its module.
precision highp float;

varying vec2 v_texCoord;

uniform sampler2D u_image;
uniform sampler2D u_luminance;
uniform vec2 u_resolution;
uniform float u_time;
uniform float u_mirror;
uniform float u_aspect;
uniform vec2 u_faceCenter;
uniform float u_faceRadius;
uniform float u_faceConfidence;
uniform float u_faceDetail;

// Texture coordinate of the picture as shown (mirrored when the setting is on).
vec2 sourceUv() {
    vec2 uv = v_texCoord;
    if (u_mirror > 0.5) uv.x = 1.0 - uv.x;
    return uv;
}

// 0 outside the face circle, up to 1 inside it, scaled by confidence and faceDetail.
// Measured on the screen (display) coordinate, where u_faceCenter is already mirrored when the
// picture is mirrored. The circle is round: x is scaled by the frame aspect (frame-height units).
float faceWeight() {
    vec2 d = (v_texCoord - u_faceCenter) * vec2(u_aspect, 1.0);
    float inside = 1.0 - smoothstep(u_faceRadius - 0.02, u_faceRadius + 0.02, length(d));
    return inside * u_faceConfidence * u_faceDetail;
}

float hash12(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453123);
}

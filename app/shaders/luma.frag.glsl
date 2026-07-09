// Luminance extraction — single channel output
precision highp float;

varying vec2 v_texCoord;
uniform sampler2D u_image;

void main() {
    vec4 color = texture2D(u_image, v_texCoord);
    // BT.601 luma (good for video sources)
    float luma = dot(color.rgb, vec3(0.299, 0.587, 0.114));
    gl_FragColor = vec4(luma, 0.0, 0.0, 1.0);
}

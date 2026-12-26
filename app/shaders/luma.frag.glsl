// Luminance pass: writes the video's luma (BT.601) into the red channel.
precision highp float;

varying vec2 v_texCoord;
uniform sampler2D u_image;

void main() {
    vec4 color = texture2D(u_image, v_texCoord);
    float luma = dot(color.rgb, vec3(0.299, 0.587, 0.114));
    gl_FragColor = vec4(luma, 0.0, 0.0, 1.0);
}

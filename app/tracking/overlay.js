// Face mesh overlay — draws landmarks on a separate canvas
// Only drawn when enabled and landmarks are available

// MediaPipe face mesh connections (indices into 468-point landmark array)
const FACEMESH_TESSELATION = [
    // Left eye
    33,133, 133,155, 155,154, 154,153, 153,145, 145,144, 144,163, 163,7,
    7,33,
    // Right eye
    362,263, 263,249, 249,390, 390,373, 373,374, 374,380, 380,381, 381,382,
    382,362,
    // Lips
    61,185, 185,40, 40,39, 39,37, 37,0, 0,267, 267,269, 269,270, 270,409,
    409,291, 291,375, 375,321, 321,405, 405,314, 314,17, 17,84, 84,181,
    181,91, 91,146, 146,78, 78,191, 191,95, 95,61,
    61,146, 146,91, 91,181, 181,84, 84,17, 17,314, 314,405, 405,321, 321,
    375, 375,291, 291,409, 409,270, 270,269, 269,267, 267,0, 0,37, 37,39,
    39,40, 40,185, 185,61, 61,95, 95,78, 78,191, 191,146,
    // Nose
    1,2, 2,3, 3,4, 4,5, 5,6, 6,197, 197,195, 195,5, 5,4,
    4,45, 45,220, 220,219, 219,237, 237,44, 44,1,
    // Face oval
    10,338, 338,297, 297,332, 332,284, 284,251, 251,389, 389,356, 356,454,
    454,323, 323,361, 361,288, 288,397, 397,365, 365,379, 379,378, 378,400,
    400,377, 377,152, 152,148, 148,176, 176,149, 149,150, 150,136, 136,172,
    172,58, 58,132, 132,93, 93,234, 234,127, 127,162, 162,21, 21,54, 54,103,
    103,67, 67,109, 109,10,
    // Eyebrows
    46,53, 53,52, 52,65, 65,55, 55,70, 70,63, 63,105, 105,66, 66,107,
    276,283, 283,282, 282,295, 295,285, 285,300, 300,293, 293,334, 334,296, 296,336,
];

export class FaceOverlay {
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.visible = false;
    }

    draw(landmarks, videoWidth, videoHeight) {
        if (!this.visible || !landmarks) {
            this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
            return;
        }

        const w = this.canvas.width;
        const h = this.canvas.height;
        this.ctx.clearRect(0, 0, w, h);

        // Scale factor from video resolution to canvas
        const sx = w / videoWidth;
        const sy = h / videoHeight;

        this.ctx.strokeStyle = 'rgba(0, 255, 255, 0.5)';
        this.ctx.lineWidth = 1;

        // Draw mesh connections
        for (let i = 0; i < FACEMESH_TESSELATION.length; i += 2) {
            const a = landmarks[FACEMESH_TESSELATION[i]];
            const b = landmarks[FACEMESH_TESSELATION[i + 1]];
            if (!a || !b) continue;

            this.ctx.beginPath();
            this.ctx.moveTo(a.x * w * sx, a.y * h * sy);
            this.ctx.lineTo(b.x * w * sx, b.y * h * sy);
            this.ctx.stroke();
        }

        // Draw landmark dots
        this.ctx.fillStyle = 'rgba(255, 255, 0, 0.6)';
        for (let i = 0; i < landmarks.length; i++) {
            const p = landmarks[i];
            this.ctx.beginPath();
            this.ctx.arc(p.x * w * sx, p.y * h * sy, 1.5, 0, Math.PI * 2);
            this.ctx.fill();
        }
    }
}

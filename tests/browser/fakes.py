"""Test doubles served through page.route. They replace only the vendor bundle and the vendor
status in /api/state; the page code under test is the real page."""

FAKE_BUNDLE = """
// Stand-in for /vendor/vision_bundle.mjs, injected by a test with page.route.
// It reports one face: 36 landmarks on a circle of radius 0.22 frame-height units around (0.3, 0.5).
export const FilesetResolver = {
  forVisionTasks: async (base) => ({ base }),
};
export const FaceLandmarker = {
  createFromOptions: async (fileset, options) => {
    window.__fakeLandmarkerOptions = options;
    return {
      detectForVideo(video) {
        window.__fakeDetections = (window.__fakeDetections || 0) + 1;
        const aspect = video.videoWidth / video.videoHeight;
        const points = [];
        for (let i = 0; i < 36; i += 1) {
          const a = (i / 36) * Math.PI * 2;
          points.push({ x: 0.3 + (0.22 * Math.cos(a)) / aspect, y: 0.5 + 0.22 * Math.sin(a), z: 0 });
        }
        return { faceLandmarks: [points] };
      },
      close() {},
    };
  },
};
"""


def fake_face_routes(vendor_status="ok"):
    """Injects a fake face model and a vendor status. Returns page.route pairs."""

    def state(route):
        response = route.fetch()
        body = response.json()
        body["vendor"] = {"status": vendor_status, "files": []}
        route.fulfill(response=response, json=body)

    def bundle(route):
        route.fulfill(status=200, content_type="text/javascript", body=FAKE_BUNDLE)

    return [("**/api/state", state), ("**/vendor/tasks-vision/vision_bundle.mjs", bundle)]


def missing_bundle_routes(status_text="missing"):
    """Server says the vendor files are missing or tampered, and the bundle answers 404/503."""

    def state(route):
        response = route.fetch()
        body = response.json()
        body["vendor"] = {"status": status_text, "files": ["vision_bundle.mjs"]}
        route.fulfill(response=response, json=body)

    def bundle(route):
        route.fulfill(status=404 if status_text == "missing" else 503, content_type="text/plain", body="not served")

    return [("**/api/state", state), ("**/vendor/tasks-vision/vision_bundle.mjs", bundle)]


def camera_init(refuse=0, refuse_audio=False):
    """Records every getUserMedia call and can refuse the first N video requests."""
    return f"""
(() => {{
  const md = navigator.mediaDevices;
  const original = md.getUserMedia.bind(md);
  window.__gum = {{ calls: 0, refuseVideo: {int(refuse)}, refuseAudio: {str(refuse_audio).lower()}, streams: [] }};
  md.getUserMedia = async (constraints) => {{
    window.__gum.calls += 1;
    if (constraints.video && window.__gum.refuseVideo > 0) {{
      window.__gum.refuseVideo -= 1;
      throw new DOMException('Permission denied by the test', 'NotAllowedError');
    }}
    if (constraints.audio && !constraints.video && window.__gum.refuseAudio) {{
      throw new DOMException('Permission denied by the test', 'NotAllowedError');
    }}
    const stream = await original(constraints);
    window.__gum.streams.push(stream);
    return stream;
  }};
}})();
"""


def no_webgl_init():
    """Makes WebGL unavailable in this page, as on a device without it."""
    return """
(() => {
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    if (type === 'webgl' || type === 'experimental-webgl') return null;
    return original.call(this, type, ...rest);
  };
})();
"""

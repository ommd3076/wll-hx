"""Face tracking and sound: missing or tampered vendor files, refused microphone, and the real model."""

from support import api
from fakes import camera_init, missing_bundle_routes


def test_missing_vendor_files_show_face_tracking_off_and_the_picture_still_works(open_page):
    # The server reports the vendor files missing (injected through /api/state) and the bundle is not served.
    s = open_page(routes=missing_bundle_routes("missing"), settings={"faceTracking": True, "currentEffect": "stipple"})
    s.wait_for("window.__wxll.camera === 'running' && window.__wxll.framesDrawn >= 3")
    assert "Face tracking off" in s.wxll("notices")
    assert s.wxll("face") == "off"
    assert s.picture().non_flat_fraction() > 0.02
    s.assert_clean()


def test_tampered_vendor_files_show_face_tracking_off_and_the_picture_still_works(open_page):
    s = open_page(routes=missing_bundle_routes("tampered"), settings={"faceTracking": True, "currentEffect": "risograph"})
    s.wait_for("window.__wxll.camera === 'running' && window.__wxll.framesDrawn >= 3")
    assert "Face tracking off" in s.wxll("notices")
    assert s.picture().non_flat_fraction() > 0.02
    s.assert_clean()


def test_refused_microphone_shows_audio_off_and_changes_nothing_else(open_page):
    s = open_page(init_script=camera_init(refuse_audio=True), settings={"audioReactive": True, "faceTracking": False})
    s.wait_for("window.__wxll.audio === 'off' && window.__wxll.camera === 'running'")
    s.wait_for("window.__wxll.framesDrawn >= 3")
    assert "Audio off" in s.wxll("notices")
    assert s.picture().non_flat_fraction() > 0.02
    assert s.wxll("effect") == "stipple"
    s.assert_clean()


def test_microphone_on_reports_audio_on_without_notices(open_page):
    s = open_page(settings={"audioReactive": True, "faceTracking": False})
    s.wait_for("window.__wxll.audio === 'on' && window.__wxll.camera === 'running'")
    s.wait_for("window.__wxll.framesDrawn >= 3")
    assert not any("Audio" in t for t in s.wxll("notices"))
    s.assert_clean()


def test_real_vendor_files_load_the_face_model_without_errors(open_page, server):
    # Uses the real files in vendor/files and the real server answer. Nothing is injected.
    # This test fails until scripts/fetch_vendor.py has filled vendor/files and the manifest matches.
    status, state = api(server.url + "/api/state")
    assert status == 200
    assert state["vendor"]["status"] == "ok", f"vendor files not ready: {state['vendor']}"
    s = open_page(settings={"faceTracking": True, "currentEffect": "stipple"})
    s.wait_for("window.__wxll.face === 'on'", budget_ms=60000)
    s.wait_for("window.__wxll.framesDrawn >= 3")
    assert not any(t.startswith("Face tracking off") for t in s.wxll("notices"))
    assert s.wxll("vendor") == "ok"
    assert s.bad_vendor == [], f"vendor requests that failed: {s.bad_vendor}"
    # MediaPipe writes its XNNPACK start-up line with console.error; it is information, not a fault.
    s.assert_clean(allow=("TensorFlow Lite XNNPACK",))

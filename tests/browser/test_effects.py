"""Each effect draws a real picture, differs from the others, and changes with a parameter.
Face detail is measured with an injected fake face model (see fakes.py). Context loss is tested
with the WEBGL_lose_context extension."""

from fakes import fake_face_routes

EFFECTS = ["stipple", "risograph", "cyanotype"]
DIFFERENT = 0.05  # at least 5 % of sampled pixels must differ


def share_changed(a, b, step=2, tolerance=3):
    total = changed = 0
    for y in range(0, a.height, step):
        for x in range(0, a.width, step):
            total += 1
            if a.differs(b, x, y, tolerance):
                changed += 1
    return changed / total


def drawn(session, frames=3):
    session.wait_for("window.__wxll.camera === 'running' && window.__wxll.framesDrawn >= " + str(frames))
    session.pump(100, 2)


def test_each_effect_draws_a_non_blank_picture_that_differs_from_the_others(open_page):
    pictures = {}
    sessions = []
    for name in EFFECTS:
        s = open_page(settings={"currentEffect": name, "faceTracking": False})
        sessions.append(s)
        drawn(s)
        pic = s.picture()
        assert pic.non_flat_fraction() > 0.02, f"{name} is blank"
        assert pic.unique_colours() >= 3, f"{name} has too few colours"
        pictures[name] = pic
    for i, a in enumerate(EFFECTS):
        for b in EFFECTS[i + 1:]:
            share = share_changed(pictures[a], pictures[b])
            assert share > DIFFERENT, f"{a} and {b} look the same ({share:.3f})"
    for s in sessions:
        s.assert_clean()


def test_stipple_dot_size_changes_the_picture(open_page):
    small = open_page(settings={"currentEffect": "stipple", "dotSize": 4, "faceTracking": False})
    drawn(small)
    a = small.picture()
    large = open_page(settings={"currentEffect": "stipple", "dotSize": 16, "faceTracking": False})
    drawn(large)
    b = large.picture()
    assert share_changed(a, b) > DIFFERENT
    small.assert_clean()
    large.assert_clean()


def test_risograph_screen_size_changes_the_picture(open_page):
    fine = open_page(settings={"currentEffect": "risograph", "dotSize": 3, "faceTracking": False})
    drawn(fine)
    a = fine.picture()
    coarse = open_page(settings={"currentEffect": "risograph", "dotSize": 14, "faceTracking": False})
    drawn(coarse)
    b = coarse.picture()
    assert share_changed(a, b) > DIFFERENT
    fine.assert_clean()
    coarse.assert_clean()


def test_cyanotype_exposure_changes_the_picture(open_page):
    dim = open_page(settings={"currentEffect": "cyanotype", "exposure": 0.4, "faceTracking": False})
    drawn(dim)
    a = dim.picture()
    bright = open_page(settings={"currentEffect": "cyanotype", "exposure": 2.8, "faceTracking": False})
    drawn(bright)
    b = bright.picture()
    assert share_changed(a, b) > DIFFERENT
    dim.assert_clean()
    bright.assert_clean()


def test_face_detail_changes_pixels_inside_the_face_circle_far_more_than_outside_with_an_injected_fake_face(open_page):
    # The face model is a fake bundle injected with page.route; the landmarks are fixed.
    # Frame is 640x360, shown at 640x360, mirrored: the face centre is at x = 0.7 * 640 = 448, y = 180.
    # Radius = 0.22 * 1.15 frame heights = 0.253 * 360 = 91 px.
    import math

    def run(detail):
        s = open_page(
            settings={"currentEffect": "stipple", "faceDetail": detail, "mirror": True, "faceTracking": True},
            routes=fake_face_routes("ok"),
        )
        # Both pages run the same fixed number of steps, so the effect's time is identical.
        s.pump(100, 60)
        assert s.wxll("face") == "on", "the injected face was not tracked"
        assert s.evaluate("window.__fakeDetections || 0") >= 2
        return s, s.picture()

    s0, base = run(0.0)
    s1, detailed = run(1.0)
    cx, cy = 448, 180
    radius = 0.22 * 1.15 * 360
    inside = []
    outside = []
    for y in range(0, base.height, 2):
        for x in range(0, base.width, 2):
            d = math.hypot(x - cx, y - cy)
            if d < 0.75 * radius:
                inside.append((x, y))
            elif d > 1.25 * radius + 6:
                outside.append((x, y))
    inside_share = sum(1 for x, y in inside if base.differs(detailed, x, y)) / len(inside)
    outside_share = sum(1 for x, y in outside if base.differs(detailed, x, y)) / len(outside)
    assert inside_share > 0.2, f"inside the face circle only {inside_share:.3f} changed"
    assert outside_share < 0.01, f"outside the face circle {outside_share:.3f} changed"
    assert inside_share > 20 * max(outside_share, 0.0001)
    s0.assert_clean()
    s1.assert_clean()


def test_context_loss_then_restore_draws_a_picture_again_for_all_three_effects(open_page):
    for name in EFFECTS:
        s = open_page(settings={"currentEffect": name, "faceTracking": False})
        drawn(s)
        assert s.picture().non_flat_fraction() > 0.02
        s.evaluate("""(() => {
            const gl = document.getElementById('view').getContext('webgl');
            window.__loseExt = gl.getExtension('WEBGL_lose_context');
            window.__loseExt.loseContext();
        })()""")
        s.pump(100, 2)
        assert s.wxll("contextLosses") == 1, f"{name}: loss not seen"
        s.evaluate("window.__loseExt.restoreContext()")
        s.wait_for("window.__wxll.contextLosses === 1 && window.__wxll.framesDrawn > 0")
        before = s.wxll("framesDrawn")
        s.wait_for(f"window.__wxll.framesDrawn >= {before + 5}")
        pic = s.picture()
        assert pic.non_flat_fraction() > 0.02, f"{name} is blank after restore"
        s.assert_clean()

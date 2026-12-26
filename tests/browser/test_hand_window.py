"""The hand window: the effect applies only inside the quadrilateral of the two hands, the plain
camera picture shows outside it, mirroring matches the picture, a thin strip works, and the window
is held for 300 ms after the hands are lost.

Hand points come from the test hook window.__wxllTestHookSetHandPoints (the camera model is not
run here). The reference picture is the plain camera: a session with no hands and effectArea window
shows the camera everywhere.
"""

import json

HOOK = "window.__wxllTestHookSetHandPoints"
VIEW = (640, 360)
TOLERANCE = 3


def landmarks(index, thumb):
    lm = [{"x": 0.5, "y": 0.5} for _ in range(21)]
    lm[4] = {"x": thumb[0], "y": thumb[1]}
    lm[8] = {"x": index[0], "y": index[1]}
    return lm


def two_hands(a_index, a_thumb, b_index, b_thumb):
    return [landmarks(a_index, a_thumb), landmarks(b_index, b_thumb)]


def set_hands(session, hands):
    value = "null" if hands is None else json.dumps(hands)
    session.evaluate(f"{HOOK}({value})")


def drawn(session, frames=3):
    # The page waits for the Start camera button unless camera access was already granted.
    session.wait_for("window.__wxll !== undefined && window.__wxll.camera !== undefined")
    if session.wxll("camera") == "idle":
        session.page.click('[data-action="start"]')
    session.wait_for("window.__wxll.camera === 'running' && window.__wxll.framesDrawn >= " + str(frames))
    session.pump(100, 2)


def px(x, y):
    """Picture coordinates (0 to 1, y down) to screenshot pixels."""
    return int(x * VIEW[0]), int(y * VIEW[1])


def differs_at(a, b, x, y):
    return a.differs(b, x, y, TOLERANCE)


def changed_fraction(a, b, x0, y0, x1, y1):
    """Share of pixels in the picture rectangle (picture coordinates) that differ."""
    total = changed = 0
    X0, Y0 = px(x0, y0)
    X1, Y1 = px(x1, y1)
    for y in range(Y0, Y1, 2):
        for x in range(X0, X1, 2):
            total += 1
            if a.differs(b, x, y, TOLERANCE):
                changed += 1
    return changed / max(total, 1)


def reference_camera(open_page, mirror=False):
    s = open_page(settings={"currentEffect": "thermal", "effectArea": "window", "handLines": False,
                            "faceTracking": False, "mirror": mirror})
    drawn(s)
    return s, s.picture()


def test_outside_the_window_is_the_camera_and_inside_is_thermal(open_page):
    ref_session, ref = reference_camera(open_page)
    s = open_page(settings={"currentEffect": "thermal", "effectArea": "window", "handLines": False,
                            "faceTracking": False, "mirror": False})
    drawn(s)
    set_hands(s, two_hands((0.2, 0.2), (0.2, 0.4), (0.6, 0.2), (0.6, 0.4)))
    s.pump(100, 3)
    pic = s.picture()
    # Corners: index A (0.2,0.2), index B (0.6,0.2), thumb B (0.6,0.4), thumb A (0.2,0.4).
    assert changed_fraction(ref, pic, 0.25, 0.25, 0.55, 0.35) > 0.9, "inside is not thermal"
    assert changed_fraction(ref, pic, 0.0, 0.0, 0.15, 1.0) == 0, "outside on the left changed"
    assert changed_fraction(ref, pic, 0.7, 0.0, 1.0, 1.0) == 0, "outside on the right changed"
    assert changed_fraction(ref, pic, 0.0, 0.5, 1.0, 1.0) == 0, "outside below changed"
    ref_session.close()
    s.assert_clean()


def test_mirroring_matches_the_picture(open_page):
    _, ref = reference_camera(open_page, mirror=True)
    s = open_page(settings={"currentEffect": "thermal", "effectArea": "window", "handLines": False,
                            "faceTracking": False, "mirror": True})
    drawn(s)
    # Hands on the left of the camera picture appear on the right of the mirrored picture.
    set_hands(s, two_hands((0.1, 0.2), (0.1, 0.4), (0.35, 0.2), (0.35, 0.4)))
    s.pump(100, 3)
    pic = s.picture()
    assert changed_fraction(ref, pic, 0.65, 0.25, 0.9, 0.35) > 0.9, "window not on the mirrored side"
    assert changed_fraction(ref, pic, 0.1, 0.25, 0.35, 0.35) == 0, "window on the unmirrored side"
    s.assert_clean()


def test_a_thin_strip_is_a_window(open_page):
    _, ref = reference_camera(open_page)
    s = open_page(settings={"currentEffect": "thermal", "effectArea": "window", "handLines": False,
                            "faceTracking": False, "mirror": False})
    drawn(s)
    # A strip about 0.012 of the height high, from x 0.1 to x 0.9 along y = 0.5.
    set_hands(s, two_hands((0.1, 0.494), (0.1, 0.506), (0.9, 0.494), (0.9, 0.506)))
    s.pump(100, 3)
    pic = s.picture()
    assert changed_fraction(ref, pic, 0.2, 0.49, 0.8, 0.51) > 0.8, "thin strip shows no effect"
    assert changed_fraction(ref, pic, 0.2, 0.3, 0.8, 0.4) == 0, "above the strip changed"
    s.assert_clean()


def test_full_area_applies_everywhere(open_page):
    _, ref = reference_camera(open_page)
    s = open_page(settings={"currentEffect": "thermal", "effectArea": "full", "handLines": False,
                            "faceTracking": False, "mirror": False})
    drawn(s)
    set_hands(s, two_hands((0.2, 0.2), (0.2, 0.4), (0.6, 0.2), (0.6, 0.4)))
    s.pump(100, 3)
    pic = s.picture()
    assert changed_fraction(ref, pic, 0.0, 0.0, 0.15, 1.0) > 0.9, "full area did not cover the picture"
    s.assert_clean()


def test_window_is_held_for_300_ms_after_the_hands_are_lost(open_page):
    _, ref = reference_camera(open_page)
    s = open_page(settings={"currentEffect": "thermal", "effectArea": "window", "handLines": False,
                            "faceTracking": False, "mirror": False})
    drawn(s)
    set_hands(s, two_hands((0.2, 0.2), (0.2, 0.4), (0.6, 0.2), (0.6, 0.4)))
    s.pump(100, 3)
    set_hands(s, [])
    s.pump(100, 2)  # 200 ms after the loss: still held
    assert changed_fraction(ref, s.picture(), 0.25, 0.25, 0.55, 0.35) > 0.9, "window dropped too early"
    s.pump(100, 3)  # well past 300 ms: plain camera again
    assert changed_fraction(ref, s.picture(), 0.0, 0.0, 1.0, 1.0) == 0, "window still shown after the hold"
    s.assert_clean()

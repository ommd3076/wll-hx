"""Start card, camera error cards, the hint after the start, and the grouped settings panel."""

from support import api
from test_camera_sync import click_text


def camera_error_init(name, message):
    """Every camera request fails with the given DOMException name."""
    return f"""
(() => {{
  const md = navigator.mediaDevices;
  window.__gum = {{ calls: 0 }};
  md.getUserMedia = async () => {{
    window.__gum.calls += 1;
    throw new DOMException({message!r}, {name!r});
  }};
}})();
"""


GROUPS = ["Effect", "Hands", "Face", "Sound", "Presets", "Camera", "More"]


def test_start_card_waits_for_a_click_when_permission_is_not_given(open_page):
    s = open_page(settings={"faceTracking": False}, permitted=False)
    s.wait_for("window.__wxll.card === 'start'")
    assert s.wxll("camera") == "idle"
    assert s.evaluate("document.querySelector('[data-card=start]').hidden === false")
    assert s.evaluate("document.querySelector('[data-card=start] button').textContent === 'Start camera'")
    assert s.evaluate("document.getElementById('gate').hidden === false")
    # The picture has not asked for the camera yet.
    s.pump(1000, 2)
    assert s.wxll("camera") == "idle", "the camera must not start before the button"
    assert s.evaluate("window.__wxll.camera") == "idle"
    s.evaluate("document.querySelector('[data-action=start]').click()")
    s.wait_for("window.__wxll.camera === 'running'")
    s.wait_for("window.__wxll.card === null")
    assert s.evaluate("document.getElementById('gate').hidden === true")
    s.assert_clean()


def test_start_card_is_a_centred_card_on_the_near_black_page(open_page):
    s = open_page(settings={"faceTracking": False}, permitted=False, viewport=(1280, 800))
    s.wait_for("window.__wxll.card === 'start'")
    box = s.evaluate("""(() => {
        const r = document.querySelector('[data-card=start]').getBoundingClientRect();
        return { x: r.x, w: r.width, y: r.y, h: r.height, vw: window.innerWidth, vh: window.innerHeight };
    })()""")
    assert abs((box["x"] + box["w"] / 2) - box["vw"] / 2) < 2, box
    assert abs((box["y"] + box["h"] / 2) - box["vh"] / 2) < 2, box
    bg = s.evaluate("getComputedStyle(document.getElementById('gate')).backgroundColor")
    assert bg == "rgb(11, 11, 12)", bg
    s.assert_clean()


def test_refused_card_says_how_to_fix_it_and_try_again_works(open_page):
    s = open_page(init_script=camera_error_init("NotAllowedError", "Permission denied by the test"), settings={"faceTracking": False})
    s.wait_for("window.__wxll.card === 'refused'")
    assert s.evaluate("document.querySelector('[data-card=refused] h2').textContent === 'Camera access is off'")
    text = s.evaluate("document.querySelector('[data-card=refused] .card-text').textContent")
    assert "Try again" in text
    click_text(s, "[data-card=refused] button", "Try again")
    s.wait_for("window.__gum.calls === 2")
    s.assert_clean()


def test_no_camera_card(open_page):
    s = open_page(init_script=camera_error_init("NotFoundError", "No camera in the test"), settings={"faceTracking": False})
    s.wait_for("window.__wxll.card === 'no-camera'")
    assert s.evaluate("document.querySelector('[data-card=no-camera] h2').textContent === 'No camera found'")
    assert s.evaluate("document.querySelector('[data-card=no-camera] button').textContent === 'Try again'")
    click_text(s, "[data-card=no-camera] button", "Try again")
    s.wait_for("window.__gum.calls === 2")
    s.assert_clean()


def test_busy_camera_card_when_another_app_holds_the_camera(open_page):
    s = open_page(init_script=camera_error_init("NotReadableError", "Could not start video source"), settings={"faceTracking": False})
    s.wait_for("window.__wxll.card === 'busy'")
    assert s.evaluate("document.querySelector('[data-card=busy] h2').textContent === 'Camera is in use'")
    assert "Another app is using the camera" in s.evaluate("document.querySelector('[data-card=busy] .card-text').textContent")
    assert s.evaluate("document.querySelector('[data-card=refused]').hidden === true")
    click_text(s, "[data-card=busy] button", "Try again")
    s.wait_for("window.__gum.calls >= 2")
    s.assert_clean()


def test_graphics_card_replaces_the_start_card(open_page):
    from fakes import no_webgl_init

    s = open_page(init_script=no_webgl_init(), settings={"faceTracking": False}, permitted=False)
    s.wait_for("window.__wxll.card === 'graphics'")
    assert s.evaluate("document.querySelector('[data-card=start]').hidden === true")
    assert s.evaluate("document.querySelector('[data-card=graphics] h2').textContent === 'Graphics not available'")
    s.assert_clean()


def test_hint_shows_after_the_start_and_goes_away_by_itself(open_page):
    s = open_page(settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running'")
    s.wait_for("!document.getElementById('hint').hidden")
    text = s.evaluate("document.getElementById('hint').textContent")
    assert "Hold up both hands" in text and "Esc" in text and "H" in text and "M" in text
    s.pump(10000, 2)
    s.wait_for("document.getElementById('hint').hidden === true", budget_ms=5000)
    s.assert_clean()


def test_settings_panel_is_grouped_and_more_is_closed(open_page):
    s = open_page(settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running'")
    s.evaluate("document.getElementById('open-panel').click()")
    s.wait_for("!document.getElementById('panel').hidden")
    titles = s.evaluate("""[...document.querySelectorAll('#panel-body > .group')].map(
        (g) => (g.querySelector('.group-title, .more-summary') || {}).textContent)""")
    assert titles == GROUPS, titles
    assert s.evaluate("document.getElementById('g-more-panel').open === false")
    # The new settings land in the right cards.
    inside = s.evaluate("""(() => {
        const within = (id, group) => document.getElementById(group).contains(document.getElementById(id));
        return {
            effectArea: within('ctl-effectArea-window', 'g-effect-panel') && within('ctl-effectArea-full', 'g-effect-panel'),
            handLines: within('ctl-handLines', 'g-hands-panel'),
            dotSize: within('ctl-dotSize', 'g-more-panel'),
            showHud: within('ctl-showHud', 'g-more-panel'),
            camera: within('ctl-cameraDeviceId', 'g-camera-panel'),
            presetsCard: !!document.querySelector('#g-presets-panel #preset-name'),
        };
    })()""")
    assert all(inside.values()), inside
    # Switches are real switches.
    assert s.evaluate("document.getElementById('ctl-handLines').getAttribute('role') === 'switch'")
    # A segmented choice saves through the schema-driven path.
    before = s.wxll("revision")
    s.evaluate("document.getElementById('ctl-effectArea-full').closest('label').click()")
    s.wait_for(f"window.__wxll.revision === {before + 1}")
    state = api(s.server.url + "/api/state")[1]
    assert state["settings"]["effectArea"] == "full", state["settings"]["effectArea"]
    s.evaluate("document.getElementById('close-panel').click()")
    s.assert_clean()


def test_cards_and_panel_fit_at_375_768_and_1280(open_page):
    for width, height in ((375, 812), (768, 1024), (1280, 800)):
        s = open_page(settings={"faceTracking": False}, permitted=False, viewport=(width, height))
        s.wait_for("window.__wxll.card === 'start'")
        assert s.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), f"{width}: start card scrolls sideways"
        s.evaluate("document.getElementById('open-panel').click()")
        s.wait_for("!document.getElementById('panel').hidden")
        assert s.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), f"{width}: panel scrolls sideways"
        s.evaluate("document.getElementById('close-panel').click()")
        s.assert_clean()
        s.close()

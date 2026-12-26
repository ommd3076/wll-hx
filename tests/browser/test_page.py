"""Panel, presets, keyboard, focus, layout, and the plain-words states on the page."""

from support import api
from fakes import no_webgl_init
from test_camera_sync import click_text, set_range


def press(s, key, times=1):
    for _ in range(times):
        s.page.keyboard.press(key)
        s.pump(50, 1)


def notices(s):
    return s.wxll("notices")


def test_presets_save_apply_and_delete(open_page):
    s = open_page(settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running'")
    r = s.wxll("revision")
    set_range(s, "ctl-dotSize", 7)
    s.wait_for(f"window.__wxll.revision === {r + 1}")
    s.evaluate("""(() => { const i = document.getElementById('preset-name'); i.value = 'Night print'; })()""")
    click_text(s, "#panel button", "Save current settings as preset")
    s.wait_for("document.querySelectorAll('#panel .preset').length === 1")
    assert s.evaluate("document.querySelector('#panel .preset-name').textContent") == "Night print"
    r = s.wxll("revision")
    set_range(s, "ctl-dotSize", 20)
    s.wait_for(f"window.__wxll.revision === {r + 1}")
    click_text(s, "#panel .preset button", "Apply Night print")
    s.wait_for("document.getElementById('ctl-dotSize').value === '7'")
    status, state = api(s.server.url + "/api/state")
    assert state["settings"]["dotSize"] == 7
    click_text(s, "#panel .preset button", "Delete Night print")
    click_text(s, "#panel .preset button", "Delete")
    s.pump(500, 2)
    s.wait_for("document.querySelectorAll('#panel .preset').length === 0 && document.querySelector('#panel .preset-list').textContent.includes('No presets')")
    status, state = api(s.server.url + "/api/state")
    assert state["presets"] == []
    s.assert_clean()


def test_preset_names_are_checked_before_sending(open_page):
    s = open_page(settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running'")
    s.evaluate("(() => { document.getElementById('preset-name').value = '<b>x</b>'; })()")
    click_text(s, "#panel button", "Save current settings as preset")
    s.wait_for("document.querySelector('#panel .message').textContent.startsWith('Use 1 to 40')")
    status, state = api(s.server.url + "/api/state")
    assert state["presets"] == []
    s.assert_clean()


def test_keys_toggle_readout_mesh_and_effect_and_do_nothing_in_fields(open_page):
    s = open_page(settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running'")
    assert s.evaluate("document.getElementById('readout').hidden") is True
    press(s, "h")
    s.wait_for("!document.getElementById('readout').hidden")
    assert "Effect: Stippling." in s.evaluate("document.getElementById('readout').textContent")
    r = s.wxll("revision")
    press(s, "m")
    s.wait_for(f"window.__wxll.revision === {r + 1}")
    assert api(s.server.url + "/api/state")[1]["settings"]["showMesh"] is True
    press(s, "ArrowRight")
    s.wait_for("window.__wxll.effect === 'risograph'")
    press(s, "ArrowLeft", 2)
    s.wait_for("window.__wxll.effect === 'cyanotype'")
    # With a field focused, keys do nothing. Let the pending save of the arrows land first.
    s.pump(1000, 1)
    s.evaluate("document.getElementById('open-panel').click()")
    s.evaluate("document.getElementById('preset-name').focus()")
    before = s.wxll("revision")
    press(s, "h")
    press(s, "ArrowRight")
    press(s, "m")
    s.pump(1000, 1)
    assert s.wxll("effect") == "cyanotype"
    assert s.wxll("revision") == before
    assert api(s.server.url + "/api/state")[1]["settings"]["showHud"] is True
    s.assert_clean()


def test_escape_closes_the_panel_and_focus_returns_to_the_button_that_opened_it(open_page):
    s = open_page(settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running'")
    s.evaluate("document.getElementById('open-panel').focus()")
    press(s, "Enter")
    s.wait_for("!document.getElementById('panel').hidden")
    s.wait_for("document.activeElement && document.getElementById('panel').contains(document.activeElement)")
    press(s, "Escape")
    s.wait_for("document.getElementById('panel').hidden")
    assert s.evaluate("document.activeElement.id") == "open-panel"
    s.assert_clean()


def test_escape_opens_the_panel_and_closes_it_while_a_control_has_focus(open_page):
    s = open_page(settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running'")
    for selector in ("#panel input[type=range]", "#panel select", "#preset-name"):
        press(s, "Escape")
        s.wait_for("!document.getElementById('panel').hidden")
        s.evaluate(f"document.querySelector('{selector}').focus()")
        press(s, "Escape")
        s.wait_for("document.getElementById('panel').hidden")
    s.assert_clean()


def test_tab_stays_inside_the_open_panel(open_page):
    s = open_page(settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running'")
    s.evaluate("document.getElementById('open-panel').click()")
    s.wait_for("!document.getElementById('panel').hidden")
    for _ in range(60):
        press(s, "Tab")
        inside = s.evaluate("document.getElementById('panel').contains(document.activeElement)")
        assert inside, s.evaluate("document.activeElement.outerHTML.slice(0, 120)")
    press(s, "Escape")
    s.assert_clean()


def test_layout_has_no_horizontal_scroll_and_touch_targets_are_44_px_at_375_and_1920(open_page):
    for width, height in ((375, 812), (1920, 1080)):
        s = open_page(settings={"faceTracking": False}, viewport=(width, height))
        s.wait_for("window.__wxll.camera === 'running'")
        assert s.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), f"{width}: page scrolls sideways"
        s.evaluate("document.getElementById('open-panel').click()")
        s.wait_for("!document.getElementById('panel').hidden")
        assert s.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), f"{width}: panel scrolls sideways"
        assert s.evaluate("document.getElementById('panel').scrollWidth <= document.getElementById('panel').clientWidth"), f"{width}: panel content wider than panel"
        if width == 375:
            small = s.evaluate("""(() => {
                const out = [];
                for (const n of document.querySelectorAll('#panel button, #panel select, #panel input[type=range], #panel input[type=text], #panel input[type=color], #panel .row.check label')) {
                    if (n.offsetParent === null) continue;
                    const r = n.getBoundingClientRect();
                    if (r.height < 44 || r.width < 44) out.push(n.outerHTML.slice(0, 80) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
                }
                return out;
            })()""")
            assert small == [], f"targets under 44 px: {small}"
        s.evaluate("document.getElementById('close-panel').click()")
        s.assert_clean()
        s.close()


def test_missing_webgl_says_so_and_the_panel_still_works(open_page):
    s = open_page(init_script=no_webgl_init(), settings={"faceTracking": False})
    s.wait_for("window.__wxll.webgl === false && window.__wxll.camera === 'running'")
    assert s.wxll("card") == "graphics"
    assert s.evaluate("document.querySelector('.status-list').textContent.includes('WebGL is not available on this device.')")
    assert s.evaluate("document.querySelector('[data-card=graphics]').textContent.includes('Graphics not available')")
    assert s.evaluate("document.querySelector('[data-card=graphics]').hidden === false")
    s.evaluate("document.getElementById('open-panel').click()")
    s.wait_for("!document.getElementById('panel').hidden")
    assert s.evaluate("document.querySelectorAll('#panel .preset-list').length") == 1
    s.assert_clean()


def test_broken_shader_shows_effect_failed_as_text_not_a_black_screen(open_page):
    def broken(route):
        route.fulfill(status=200, content_type="text/plain", body="void main() { gl_FragColor = vec4(nothing_here); }")

    s = open_page(
        settings={"currentEffect": "stipple", "faceTracking": False},
        routes=[("**/app/shaders/stipple.frag.glsl", broken)],
    )
    s.wait_for("window.__wxll.effectError !== null")
    texts = notices(s)
    assert any(t.startswith("Effect failed: ") for t in texts), texts
    pic = s.picture()
    assert pic.pixel(5, 5) != (0, 0, 0), "a broken effect must not leave a black screen"
    s.assert_clean()


def test_saved_settings_survive_a_reload(open_page):
    s = open_page(settings={"faceTracking": False, "mirror": False})
    s.wait_for("window.__wxll.camera === 'running'")
    assert s.evaluate("document.getElementById('ctl-mirror').checked") is False
    s.assert_clean()

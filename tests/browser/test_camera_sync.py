"""Camera recovery, refusals, and settings saving across windows and restarts."""

from support import api
from fakes import camera_init


def set_range(s, element_id, value):
    s.evaluate(f"""(() => {{
        const el = document.getElementById('{element_id}');
        el.value = '{value}';
        el.dispatchEvent(new Event('input'));
    }})()""")


def click_text(s, selector, text):
    found = s.evaluate(f"""(() => {{
        const b = [...document.querySelectorAll('{selector}')].find((n) => n.textContent.trim() === {text!r});
        if (b) b.click();
        return !!b;
    }})()""")
    assert found, f"no {selector} with text {text!r}"


def test_track_ended_leads_to_a_retry_and_a_picture_again(open_page):
    s = open_page(init_script=camera_init(), settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running' && window.__wxll.framesDrawn >= 3")
    s.evaluate("window.__gum.streams[0].getVideoTracks()[0].dispatchEvent(new Event('ended'))")
    s.wait_for("window.__gum.calls >= 2 && window.__wxll.camera === 'running'")
    before = s.wxll("framesDrawn")
    s.wait_for(f"window.__wxll.framesDrawn >= {before + 5}")
    assert s.picture().non_flat_fraction() > 0.02
    assert s.evaluate("window.__gum.streams.length") == 2
    s.assert_clean()


def test_camera_refused_shows_a_message_and_a_button_then_retries_slowly(open_page):
    s = open_page(init_script=camera_init(refuse=2), settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'refused'")
    assert s.wxll("card") == "refused"
    assert s.evaluate("document.querySelector('[data-card=refused]').textContent.includes('Camera access is off')")
    assert s.evaluate("document.querySelector('[data-card=refused] button').textContent === 'Try again'")
    s.pump(29000, 1)
    assert s.evaluate("window.__gum.calls") == 1, "retried too soon after a refusal"
    click_text(s, "[data-card=refused] button", "Try again")
    s.wait_for("window.__gum.calls === 2")
    s.wait_for("window.__wxll.camera === 'refused'")
    s.pump(31000, 1)
    s.wait_for("window.__wxll.camera === 'running'")
    s.wait_for("window.__wxll.framesDrawn >= 3")
    assert s.picture().non_flat_fraction() > 0.02
    s.assert_clean()


def test_second_window_wins_and_the_first_takes_the_newer_state_on_a_409(open_page):
    a = open_page(settings={"faceTracking": False})
    a.wait_for("window.__wxll.camera === 'running'")
    r0 = a.wxll("revision")
    b = open_page()
    b.wait_for("window.__wxll.camera === 'running'")
    set_range(b, "ctl-dotSize", 10)
    b.wait_for(f"window.__wxll.revision === {r0 + 1}")
    set_range(a, "ctl-dotSize", 6)
    a.wait_for(f"window.__wxll.revision === {r0 + 1}")
    a.wait_for("window.__wxll.notices.some((t) => t.startsWith('Settings changed in another window'))")
    assert a.evaluate("document.getElementById('ctl-dotSize').value") == "10"
    status, state = api(a.server.url + "/api/state")
    assert state["settings"]["dotSize"] == 10, "the server must keep the newer value"
    a.assert_clean(allow=("status of 409",))
    b.assert_clean()


def test_drag_on_a_slider_sends_few_requests_and_the_last_value_arrives(open_page):
    s = open_page(settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running'")
    before = len(s.puts)
    value = 0.1
    for _ in range(40):
        value = round(value + 0.01, 2)
        set_range(s, "ctl-density", value)
        s.pump(50, 1)
    s.pump(3000, 1)
    sent = len(s.puts) - before
    assert 1 <= sent <= 4, f"{sent} requests for one drag"
    s.wait_for(f"window.__wxll.revision >= {s.settings()['revision']}")
    assert abs(s.settings()["settings"]["density"] - value) < 1e-9
    s.assert_clean()


def test_server_stopped_then_started_saves_the_last_value(open_page, server):
    s = open_page(settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running'")
    r = s.wxll("revision")
    set_range(s, "ctl-dotSize", 9)
    s.wait_for(f"window.__wxll.revision === {r + 1}")
    server.stop()
    set_range(s, "ctl-dotSize", 11)
    s.wait_for("window.__wxll.notices.some((t) => t === 'Not saved. Trying again.')")
    s.pump(3000, 1)
    server.start()
    s.wait_for("!window.__wxll.notices.some((t) => t.startsWith('Not saved'))", budget_ms=120000)
    status, state = api(server.url + "/api/state")
    assert status == 200
    assert state["settings"]["dotSize"] == 11, "the last value did not arrive"
    assert s.evaluate("document.getElementById('ctl-dotSize').value") == "11"
    s.assert_clean(allow=("ERR_CONNECTION_REFUSED",))


def test_a_pending_change_is_sent_when_the_page_closes(open_page):
    s = open_page(settings={"faceTracking": False})
    s.wait_for("window.__wxll.camera === 'running'")
    set_range(s, "ctl-density", 0.33)
    # The save timer cannot run while the clock is paused, so only the close path can send it.
    s.page.close()
    s.context.close()
    deadline_ok = False
    for _ in range(60):
        status, state = api(s.server.url + "/api/state")
        if abs(state["settings"]["density"] - 0.33) < 1e-9:
            deadline_ok = True
            break
        import time

        time.sleep(0.2)
    assert deadline_ok, "the pending change did not reach the server before the page closed"

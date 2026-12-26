"""Browser test fixtures: one Chromium, a fake camera still, a server per test, and page sessions.

Time is controlled by Playwright's clock: frames and timers run only when a test pumps them,
so pixel comparisons are deterministic. Network answers are real.
"""

import os
import time
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

from support import ServerProcess, Picture, api, write_y4m

FIXED_NOW = 1_700_000_000_000
LOCAL_HOSTS = ("127.0.0.1",)

# Graphics mode: WXLL_GRAPHICS=swiftshader or WXLL_GRAPHICS=d3d11 overrides the default.
# Default on Windows is the GPU (d3d11); elsewhere (CI) software rendering (swiftshader).
_GRAPHICS_ARGS = {
    "swiftshader": ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    "d3d11": ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"],
}


def graphics_args():
    mode = os.environ.get("WXLL_GRAPHICS")
    if mode is None:
        mode = "d3d11" if os.name == "nt" else "swiftshader"
    if mode not in _GRAPHICS_ARGS:
        raise RuntimeError(f"WXLL_GRAPHICS must be one of {', '.join(_GRAPHICS_ARGS)}")
    return list(_GRAPHICS_ARGS[mode])


CHROME_ARGS = [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    *graphics_args(),
    "--autoplay-policy=no-user-gesture-required",
    "--mute-audio",
]


def chromium_executable():
    """WXLL_CHROMIUM wins. Otherwise the newest headless shell in the Playwright cache."""
    env = os.environ.get("WXLL_CHROMIUM")
    if env:
        return env
    roots = [
        Path(os.environ.get("LOCALAPPDATA", "")) / "ms-playwright",
        Path.home() / ".cache" / "ms-playwright",
    ]
    found = []
    for root in roots:
        if not root.is_dir():
            continue
        for path in root.glob("chromium_headless_shell-*/*/chrome-headless-shell*"):
            if path.is_file() and path.suffix.lower() in ("", ".exe"):
                found.append(path)
    if not found:
        raise RuntimeError("no Chromium found: set WXLL_CHROMIUM or install the Playwright browsers")

    def version(p):
        for part in p.parts:
            if part.startswith("chromium_headless_shell-"):
                return int(part.rsplit("-", 1)[1])
        return 0

    return str(sorted(found, key=version)[-1])


@pytest.fixture(scope="session")
def still_clip(tmp_path_factory):
    return write_y4m(tmp_path_factory.mktemp("clip") / "still.y4m", 640, 360, 1)


@pytest.fixture(scope="session")
def browser(still_clip):
    with sync_playwright() as pw:
        args = CHROME_ARGS + [f"--use-file-for-fake-video-capture={still_clip}"]
        b = pw.chromium.launch(executable_path=chromium_executable(), headless=True, args=args)
        yield b
        b.close()


@pytest.fixture
def server(tmp_path):
    srv = ServerProcess(tmp_path / "state").start()
    yield srv
    srv.stop()


class Session:
    """One page with its own context, a frozen clock, and recorded errors and requests."""

    def __init__(self, browser, server, viewport, init_script, routes, permitted=True):
        self.server = server
        self.context = browser.new_context(viewport=viewport, device_scale_factor=1)
        # With permission already granted the picture starts by itself; without it the Start card shows.
        if permitted:
            self.context.grant_permissions(["camera"], origin=server.url)
        self.page = self.context.new_page()
        self.console_errors = []
        self.page_errors = []
        self.external = []
        self.requests = []
        self.puts = []
        self.bad_vendor = []
        self.page.on("response", self._response)
        self.page.on("console", self._console)
        self.page.on("pageerror", lambda e: self.page_errors.append(str(e)))
        self.page.on("request", self._request)
        if init_script:
            self.context.add_init_script(init_script)
        for pattern, handler in (routes or []):
            self.page.route(pattern, handler)
        self.page.clock.install(time=FIXED_NOW)
        self.page.clock.pause_at(FIXED_NOW + 1000)

    def _console(self, msg):
        if msg.type == "error":
            self.console_errors.append(msg.text)

    def _response(self, res):
        if res.status >= 400 and "/vendor/" in res.url:
            self.bad_vendor.append(f"{res.status} {res.url}")

    def _request(self, req):
        self.requests.append(req.url)
        if req.method == "PUT" and "/api/settings" in req.url:
            self.puts.append(req.url)
        host = req.url.split("//", 1)[-1].split("/", 1)[0]
        scheme = req.url.split(":", 1)[0]
        if scheme in ("http", "https", "ws", "wss") and host != f"127.0.0.1:{self.server.port}":
            self.external.append(req.url)

    def goto(self, path="/"):
        self.page.goto(self.server.url + path)
        return self

    def evaluate(self, js):
        return self.page.evaluate(js)

    def wxll(self, key):
        return self.page.evaluate(f"window.__wxll.{key}")

    def pump(self, ms=100, steps=1):
        """Advances the fake clock: frames and timers run. Short real pauses let network answers arrive."""
        for _ in range(steps):
            self.page.clock.run_for(ms)
            time.sleep(0.005)

    def wait_for(self, js, budget_ms=30000, step_ms=100):
        """Pumps until the JS expression is true. Fails with the last value if it never is."""
        waited = 0
        last = None
        while waited <= budget_ms:
            last = self.page.evaluate(f"(() => {{ try {{ return !!({js}); }} catch (e) {{ return false; }} }})()")
            if last:
                return True
            self.pump(step_ms)
            waited += step_ms
            time.sleep(0.01)
        raise AssertionError(f"timed out waiting for: {js} (last {last})")

    def picture(self, selector="#view"):
        return Picture(self.page.locator(selector).screenshot())

    def settings(self):
        status, body = api(self.server.url + "/api/state")
        assert status == 200
        return body

    def assert_clean(self, allow=()):
        """No uncaught errors, no console errors, no requests to other hosts.

        allow: substrings of console errors that a test causes on purpose (for example the
        browser's own line for a 409 answer or a refused connection while the server is stopped).
        """
        assert self.page_errors == [], f"uncaught page errors: {self.page_errors}"
        left = [e for e in self.console_errors if not any(a in e for a in allow)]
        assert left == [], f"console errors: {left}"
        assert self.external == [], f"requests to other hosts: {self.external}"

    def close(self):
        self.context.close()


@pytest.fixture
def open_page(browser, server):
    """Factory: open_page(settings=None, viewport=(640, 360), init_script=None, routes=None).

    settings is a partial patch applied to the server before the page loads.
    """
    sessions = []

    def factory(settings=None, viewport=(640, 360), init_script=None, routes=None, path="/", permitted=True):
        if settings:
            status, state = api(server.url + "/api/state")
            merged = dict(state["settings"])
            merged.update(settings)
            status, out = api(server.url + "/api/settings", "PUT", {"revision": state["revision"], "settings": merged})
            assert status == 200, out
        s = Session(browser, server, {"width": viewport[0], "height": viewport[1]}, init_script, routes, permitted)
        sessions.append(s)
        s.goto(path)
        return s

    yield factory
    for s in sessions:
        s.close()

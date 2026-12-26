"""Route table, headers, host and origin checks, and hostile input. In-process server."""

import json

import pytest

from conftest import call, settings_body
from server.schema import defaults

CSP_PARTS = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
]


def test_healthz_reads_the_database(live):
    status, headers, body = call(live.server_address[1], "GET", "/healthz")
    assert status == 200
    assert body == {"status": "ok", "schema": 1}
    assert headers["cache-control"] == "no-store"


def test_state_has_schema_settings_presets_and_vendor(live):
    port = live.server_address[1]
    status, _, body = call(port, "GET", "/api/state")
    assert status == 200
    assert body["revision"] == 1
    assert body["settings"] == json.loads(json.dumps(body["settings"]))
    assert set(body["settings"]) == set(defaults())
    assert body["presets"] == []
    keys = [item["key"] for item in body["schema"]]
    assert keys == list(defaults())
    effect = next(item for item in body["schema"] if item["key"] == "currentEffect")
    assert effect["options"] == ["stipple", "risograph", "cyanotype", "thermal"]
    assert body["vendor"]["status"] == "ok"
    assert body["vendor"]["files"] == []


def test_every_answer_has_the_security_headers(live):
    port = live.server_address[1]
    for method, path in [("GET", "/healthz"), ("GET", "/api/state"), ("GET", "/nope"), ("DELETE", "/healthz")]:
        _, headers, _ = call(port, method, path)
        csp = headers["content-security-policy"]
        for part in CSP_PARTS:
            assert part in csp
        assert headers["x-content-type-options"] == "nosniff"
        assert headers["referrer-policy"] == "no-referrer"
        assert headers["permissions-policy"] == "camera=(self), microphone=(self), geolocation=()"


def test_static_files_have_the_right_types(live):
    port = live.server_address[1]
    status, headers, body = call(port, "GET", "/")
    assert status == 200
    assert headers["content-type"].startswith("text/html")
    assert b"<html" in body.lower() or b"<!doctype" in body.lower()
    status, headers, _ = call(port, "GET", "/app/shaders/luma.frag.glsl")
    assert status == 200
    assert headers["content-type"].startswith("text/plain")
    status, headers, _ = call(port, "GET", "/app/index.html")
    assert status == 200


@pytest.mark.parametrize(
    "path",
    [
        "/app/../server/app.py",
        "/app/%2e%2e/server/app.py",
        "/app/..%2fserver%2fapp.py",
        "/app/..%5cserver",
        "/app/",
        "/app//index.html",
        "/app/nothing-here.js",
        "/app",
        "/app/shaders",
        "/vendor/../../server/app.py",
        "/vendor/not-in-manifest.js",
        "/vendor/",
        "/api/state/",
        "/api",
        "/%00",
    ],
)
def test_hostile_paths_are_not_served(live, path):
    status, _, body = call(live.server_address[1], "GET", path)
    assert status in (403, 404), (path, status)
    assert b"def " not in body and b"import " not in body


def test_unknown_method_is_405_with_allow(live):
    port = live.server_address[1]
    status, headers, _ = call(port, "POST", "/healthz")
    assert status == 405
    assert headers["allow"] == "GET"
    status, headers, _ = call(port, "HEAD", "/api/state")
    assert status == 405
    status, _, _ = call(port, "PATCH", "/api/settings")
    assert status == 405


def test_wrong_host_is_refused_everywhere(live):
    port = live.server_address[1]
    for path in ["/healthz", "/api/state", "/", "/app/index.html"]:
        status, _, _ = call(port, "GET", path, host="evil.example")
        assert status == 403, path
    status, _, _ = call(port, "GET", "/healthz", host=f"127.0.0.1:{port + 1}")
    assert status == 403
    status, _, _ = call(port, "GET", "/healthz", host=f"localhost:{port}")
    assert status == 200


def test_writes_need_json_content_type(live):
    port = live.server_address[1]
    body = json.dumps(settings_body(1)).encode()
    status, _, _ = call(port, "PUT", "/api/settings", raw=body, headers={"Content-Type": "text/plain"})
    assert status == 415
    status, _, _ = call(port, "PUT", "/api/settings", raw=body, headers={"Content-Type": "application/x-www-form-urlencoded"})
    assert status == 415
    status, _, _ = call(port, "DELETE", "/api/presets/a", headers={"Content-Type": "text/plain"})
    assert status == 415
    status, _, body_out = call(port, "GET", "/api/state")
    assert body_out["revision"] == 1


def test_cross_origin_writes_are_refused(live):
    port = live.server_address[1]
    body = settings_body(1)
    for origin in ["http://evil.example", f"http://127.0.0.1:{port + 1}", "null", f"https://127.0.0.1:{port}"]:
        status, _, _ = call(port, "PUT", "/api/settings", body=body, headers={"Origin": origin})
        assert status == 403, origin
    status, _, _ = call(port, "PUT", "/api/settings", body=body, headers={"Origin": f"http://127.0.0.1:{port}"})
    assert status == 200
    status, _, _ = call(port, "PUT", "/api/settings", body=settings_body(2), headers={"Origin": f"http://localhost:{port}"})
    assert status == 403


def test_oversized_body_is_413_before_it_is_read(live):
    port = live.server_address[1]
    raw = b"{" + b" " * (16 * 1024) + b"}"
    status, _, _ = call(port, "PUT", "/api/settings", raw=raw)
    assert status == 413


@pytest.mark.parametrize(
    "raw",
    [
        b"not json",
        b"[1,2,3]",
        b'{"revision": 1, "settings": {"mirror": NaN}}',
        b'{"revision": Infinity, "settings": {}}',
        b"\xff\xfe",
        b"[" * 10000,
    ],
)
def test_bad_json_is_400(live, raw):
    status, _, body = call(live.server_address[1], "PUT", "/api/settings", raw=raw)
    assert status == 400
    assert "error" in body


def test_settings_body_shape_is_checked(live):
    port = live.server_address[1]
    full = dict(defaults())
    cases = [
        {"settings": full},
        {"revision": 1},
        {"revision": 1, "settings": full, "extra": 1},
        {"revision": "1", "settings": full},
        {"revision": True, "settings": full},
        {"revision": -1, "settings": full},
        {"revision": 1.5, "settings": full},
        {"revision": 1, "settings": "text"},
        {"revision": 1, "settings": dict(full, unknownKey=1)},
        {"revision": 1, "settings": {k: v for k, v in full.items() if k != "mirror"}},
        {"revision": 1, "settings": dict(full, mirror=1)},
        {"revision": 1, "settings": dict(full, faceDetail=True)},
        {"revision": 1, "settings": dict(full, faceDetail=1.5)},
        {"revision": 1, "settings": dict(full, dotSize=99)},
        {"revision": 1, "settings": dict(full, currentEffect="pixel")},
        {"revision": 1, "settings": dict(full, inkColor=[0, 0])},
        {"revision": 1, "settings": dict(full, inkColor=[0, 0, 2])},
        {"revision": 1, "settings": dict(full, cameraDeviceId="x" * 257)},
        {"revision": 1, "settings": dict(full, cameraDeviceId=5)},
        {"revision": 1, "settings": dict(full, exposure=float("nan"))},
        {"revision": 1, "settings": dict(full, exposure=float("inf"))},
        {"revision": 1, "settings": dict(full, angleOffset="10")},
    ]
    for body in cases:
        status, _, out = call(port, "PUT", "/api/settings", body=body)
        assert status == 400, body
        assert isinstance(out.get("error"), str)
    status, _, _ = call(port, "GET", "/api/state")
    assert status == 200


def test_valid_settings_are_stored_and_returned(live):
    port = live.server_address[1]
    status, _, out = call(port, "PUT", "/api/settings", body=settings_body(1, mirror=False, dotSize=12, cameraDeviceId="cam-1"))
    assert status == 200
    assert out["revision"] == 2
    assert out["settings"]["mirror"] is False
    assert out["settings"]["dotSize"] == 12
    _, _, state = call(port, "GET", "/api/state")
    assert state["settings"]["cameraDeviceId"] == "cam-1"
    assert state["revision"] == 2


def test_stale_revision_is_409_with_current_state(live):
    port = live.server_address[1]
    call(port, "PUT", "/api/settings", body=settings_body(1, exposure=2.0))
    status, _, out = call(port, "PUT", "/api/settings", body=settings_body(1, exposure=0.5))
    assert status == 409
    assert out["error"]
    assert out["revision"] == 2
    assert out["settings"]["exposure"] == 2.0


def test_missing_content_length_is_400(live):
    import socket

    port = live.server_address[1]
    with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
        request = (
            "PUT /api/settings HTTP/1.1\r\nHost: 127.0.0.1:%d\r\n"
            "Content-Type: application/json\r\nConnection: close\r\n\r\n" % port
        )
        sock.sendall(request.encode("ascii"))
        answer = b""
        while True:
            chunk = sock.recv(4096)
            if not chunk:
                break
            answer += chunk
    assert answer.startswith(b"HTTP/1.0 400") or answer.startswith(b"HTTP/1.1 400")


def test_slow_client_is_cut_off_by_the_socket_timeout(live):
    import socket

    port = live.server_address[1]
    with socket.create_connection(("127.0.0.1", port), timeout=30) as sock:
        sock.sendall(b"GET /healthz HTTP/1.1\r\nHost: 127.0.0.1:%d\r\n" % port)
        # Never finish the headers; the server must close the connection within its timeout.
        sock.settimeout(20)
        data = sock.recv(4096)
        assert data == b""

"""Shared helpers for the server tests. Every test gets its own state folder."""

import http.client
import json
import os
import subprocess
import sys
import threading
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from server.app import make_server  # noqa: E402
from server.schema import defaults  # noqa: E402


@pytest.fixture(autouse=True)
def state_env(tmp_path, monkeypatch):
    """Every test runs with WXLL_STATE_DIR pointing at a temporary folder."""
    state = tmp_path / "state"
    monkeypatch.setenv("WXLL_STATE_DIR", str(state))
    monkeypatch.delenv("WXLL_FAULT_POINT", raising=False)
    return state


def call(port, method, path, body=None, raw=None, headers=None, host=None):
    """Send one request to 127.0.0.1:port and return (status, headers dict, parsed or bytes)."""
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    hdrs = {"Host": host or f"127.0.0.1:{port}"}
    if body is not None:
        raw = json.dumps(body).encode("utf-8")
    if method in ("PUT", "POST", "DELETE") and "Content-Type" not in (headers or {}):
        hdrs["Content-Type"] = "application/json"
    if method in ("PUT", "POST") and raw is None:
        raw = b""
    hdrs.update(headers or {})
    conn.request(method, path, body=raw, headers=hdrs)
    resp = conn.getresponse()
    data = resp.read()
    conn.close()
    out_headers = {k.lower(): v for k, v in resp.getheaders()}
    if method == "HEAD":
        return resp.status, out_headers, b""
    ctype = out_headers.get("content-type", "")
    if "application/json" in ctype:
        return resp.status, out_headers, json.loads(data.decode("utf-8"))
    return resp.status, out_headers, data


def settings_body(revision, **changes):
    settings = dict(defaults())
    settings.update(changes)
    return {"revision": revision, "settings": settings}


@pytest.fixture
def live(state_env):
    """An in-process server on a free port, serving the real app folder and vendor manifest."""
    httpd = make_server(0, state_env)
    thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
    thread.start()
    try:
        yield httpd
    finally:
        httpd.shutdown()
        httpd.server_close()


def start_process(state_dir, fault=None, extra_args=()):
    """Run python -m server as a child process on port 0. Returns (Popen, port)."""
    env = dict(os.environ)
    env["WXLL_STATE_DIR"] = str(state_dir)
    if fault:
        env["WXLL_FAULT_POINT"] = fault
    else:
        env.pop("WXLL_FAULT_POINT", None)
    flags = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {}
    proc = subprocess.Popen(
        [sys.executable, "-m", "server", "--port", "0", "--state-dir", str(state_dir), *extra_args],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        **flags,
    )
    line = proc.stdout.readline()
    prefix = "listening on http://127.0.0.1:"
    if not line.startswith(prefix):
        proc.kill()
        raise AssertionError(f"unexpected first line: {line!r} {proc.stderr.read()}")
    return proc, int(line.strip()[len(prefix):])

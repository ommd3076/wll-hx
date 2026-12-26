"""Crash tests: named fault points exit with code 86, and random kills never lose an acknowledged save."""

import http.client
import random
import sqlite3
import threading
import time

import pytest

from conftest import call, settings_body, start_process
from server.schema import validate_settings
from server.store import Store

LOST_ANSWER = (OSError, http.client.HTTPException)


def _send_and_expect_crash(proc, port, method, path, body):
    try:
        call(port, method, path, body=body)
    except LOST_ANSWER:
        pass
    assert proc.wait(timeout=30) == 86


def _stop(proc):
    proc.kill()
    proc.wait(timeout=30)
    for stream in (proc.stdout, proc.stderr):
        if stream:
            stream.close()


def test_crash_before_settings_commit_leaves_the_old_state(state_env):
    proc, port = start_process(state_env, fault="settings.before_commit")
    _send_and_expect_crash(proc, port, "PUT", "/api/settings", settings_body(1, dotSize=12))
    state = Store(state_env).get_state()
    assert state["revision"] == 1
    assert state["settings"]["dotSize"] == 4.0


def test_crash_after_settings_commit_keeps_the_new_state(state_env):
    proc, port = start_process(state_env, fault="settings.after_commit")
    _send_and_expect_crash(proc, port, "PUT", "/api/settings", settings_body(1, dotSize=12))
    state = Store(state_env).get_state()
    assert state["revision"] == 2
    assert state["settings"]["dotSize"] == 12.0


def test_crash_before_preset_commit_creates_nothing(state_env):
    proc, port = start_process(state_env, fault="preset.before_commit")
    _send_and_expect_crash(proc, port, "PUT", "/api/presets/Bright", settings_body(0, exposure=3.0))
    assert Store(state_env).get_state()["presets"] == []


def test_crash_before_apply_commit_keeps_the_old_settings(state_env):
    proc, port = start_process(state_env)
    status, _, _ = call(port, "PUT", "/api/presets/Bright", body=settings_body(0, exposure=3.0))
    assert status == 200
    _stop(proc)
    proc, port = start_process(state_env, fault="apply.before_commit")
    _send_and_expect_crash(proc, port, "POST", "/api/presets/Bright/apply", {"revision": 1})
    state = Store(state_env).get_state()
    assert state["revision"] == 1
    assert state["settings"]["exposure"] == 1.2
    assert [p["name"] for p in state["presets"]] == ["Bright"]


@pytest.mark.parametrize("round_index", range(3))
def test_random_kills_during_writes_keep_every_acknowledged_save(state_env, round_index):
    """Kill the process at random points while writers run. Every acknowledged revision must still exist."""
    rng = random.Random(1000 + round_index)
    proc, port = start_process(state_env)
    acknowledged = [1]
    done = threading.Event()

    def writer():
        revision = 1
        for i in range(400):
            try:
                status, _, body = call(port, "PUT", "/api/settings", body=settings_body(revision, dotSize=2 + i % 20))
            except LOST_ANSWER:
                break
            if status != 200:
                break
            revision = body["revision"]
            acknowledged.append(revision)
        done.set()

    thread = threading.Thread(target=writer)
    thread.start()
    time.sleep(rng.uniform(0.3, 1.2))
    proc.kill()
    proc.wait(timeout=30)
    thread.join(timeout=30)
    proc.stdout.close()
    proc.stderr.close()

    state = Store(state_env).get_state()
    assert state["revision"] >= max(acknowledged)
    validate_settings(state["settings"])
    conn = sqlite3.connect(str(state_env / "wxll-hx.db"))
    try:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        conn.close()
    assert done.is_set()

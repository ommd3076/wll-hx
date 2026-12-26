"""Process behaviour: first line, clean stop on the stop signal, refusal of a newer database, busy port."""

import os
import signal
import socket
import sqlite3
import subprocess
import sys

import pytest

from conftest import ROOT, call, start_process


def _stop_signal():
    # SIGTERM on POSIX. On Windows the server handles SIGBREAK (Ctrl+Break), which is the
    # only stop signal a test can send to a child process there.
    return signal.CTRL_BREAK_EVENT if os.name == "nt" else signal.SIGTERM


def test_first_line_is_the_listening_message_and_port_zero_works(state_env):
    proc, port = start_process(state_env)
    try:
        assert port > 0
        status, _, body = call(port, "GET", "/healthz")
        assert status == 200 and body["status"] == "ok"
    finally:
        proc.send_signal(_stop_signal())
        assert proc.wait(timeout=30) == 0


def test_stop_signal_stops_the_server_cleanly(state_env):
    proc, port = start_process(state_env)
    assert call(port, "GET", "/healthz")[0] == 200
    proc.send_signal(_stop_signal())
    assert proc.wait(timeout=30) == 0
    assert "stopped" in proc.stdout.read()
    proc.stdout.close()
    proc.stderr.close()


def test_newer_database_is_refused_at_start(state_env):
    state_env.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(state_env / "wxll-hx.db"))
    conn.execute("PRAGMA user_version = 99")
    conn.commit()
    conn.close()
    result = subprocess.run(
        [sys.executable, "-m", "server", "--port", "0", "--state-dir", str(state_env)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 2
    assert "newer version" in result.stderr


def test_busy_port_is_an_error_not_a_crash(state_env):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as blocker:
        blocker.bind(("127.0.0.1", 0))
        blocker.listen(1)
        busy = blocker.getsockname()[1]
        result = subprocess.run(
            [sys.executable, "-m", "server", "--port", str(busy), "--state-dir", str(state_env)],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            timeout=60,
        )
    assert result.returncode == 1
    assert "cannot start" in result.stderr


def test_port_out_of_range_is_refused(state_env):
    result = subprocess.run(
        [sys.executable, "-m", "server", "--port", "70000", "--state-dir", str(state_env)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 2

"""Store behaviour: compare-and-swap under concurrency, first open, presets, apply, delete."""

import sqlite3
import threading

import pytest

from conftest import call, settings_body
from server.schema import defaults
from server.store import MAX_PRESETS, BadRequest, Conflict, NotFound, Store


def test_eight_writers_with_one_revision_only_one_wins(live):
    port = live.server_address[1]
    barrier = threading.Barrier(8)
    results = []
    lock = threading.Lock()

    def writer(index):
        barrier.wait()
        status, _, _ = call(port, "PUT", "/api/settings", body=settings_body(1, dotSize=2 + index))
        with lock:
            results.append(status)

    threads = [threading.Thread(target=writer, args=(i,)) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == [200] + [409] * 7
    _, _, state = call(live.server_address[1], "GET", "/api/state")
    assert state["revision"] == 2


def test_first_open_race_creates_one_schema_and_one_settings_row(state_env):
    barrier = threading.Barrier(8)
    errors = []

    def opener():
        barrier.wait()
        try:
            Store(state_env).health()
        except Exception as exc:  # collected and asserted below
            errors.append(repr(exc))

    threads = [threading.Thread(target=opener) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    conn = sqlite3.connect(str(state_env / "wxll-hx.db"))
    try:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == 1
        assert conn.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
        assert conn.execute("SELECT COUNT(*) FROM settings").fetchone()[0] == 1
        assert conn.execute("SELECT revision FROM settings").fetchone()[0] == 1
    finally:
        conn.close()


def test_preset_save_apply_delete_round_trip(live):
    port = live.server_address[1]
    status, _, saved = call(port, "PUT", "/api/presets/Warm%201", body=settings_body(0, exposure=2.5))
    assert status == 200
    assert saved["revision"] == 1
    assert saved["name"] == "Warm 1"
    status, _, body = call(port, "PUT", "/api/presets/Warm%201", body=settings_body(0, exposure=1.0))
    assert status == 409
    status, _, body = call(port, "PUT", "/api/presets/Warm%201", body=settings_body(1, exposure=1.0))
    assert status == 200 and body["revision"] == 2

    status, _, got = call(port, "GET", "/api/presets/Warm%201")
    assert status == 200
    assert got["settings"]["exposure"] == 1.0

    _, _, state = call(port, "GET", "/api/state")
    assert [p["name"] for p in state["presets"]] == ["Warm 1"]
    assert state["presets"][0]["revision"] == 2

    status, _, applied = call(port, "POST", "/api/presets/Warm%201/apply", body={"revision": 1})
    assert status == 200
    assert applied["revision"] == 2
    assert applied["settings"]["exposure"] == 1.0
    status, _, _ = call(port, "POST", "/api/presets/Warm%201/apply", body={"revision": 1})
    assert status == 409

    status, _, _ = call(port, "DELETE", "/api/presets/Warm%201?revision=1")
    assert status == 409
    status, _, deleted = call(port, "DELETE", "/api/presets/Warm%201?revision=2")
    assert status == 200
    status, _, _ = call(port, "GET", "/api/presets/Warm%201")
    assert status == 404
    status, _, _ = call(port, "DELETE", "/api/presets/Warm%201?revision=2")
    assert status == 404


def test_apply_replaces_all_settings_in_one_step(live):
    port = live.server_address[1]
    call(port, "PUT", "/api/presets/p", body=settings_body(0, cameraDeviceId="cam-x", currentEffect="cyanotype"))
    call(port, "PUT", "/api/settings", body=settings_body(1, dotSize=20))
    status, _, applied = call(port, "POST", "/api/presets/p/apply", body={"revision": 2})
    assert status == 200
    _, _, state = call(port, "GET", "/api/state")
    assert state["revision"] == 3
    assert state["settings"]["currentEffect"] == "cyanotype"
    assert state["settings"]["cameraDeviceId"] == "cam-x"
    assert state["settings"]["dotSize"] == defaults()["dotSize"]


def test_apply_of_missing_preset_changes_nothing(live):
    port = live.server_address[1]
    status, _, _ = call(port, "POST", "/api/presets/none/apply", body={"revision": 1})
    assert status == 404
    _, _, state = call(port, "GET", "/api/state")
    assert state["revision"] == 1


@pytest.mark.parametrize("name", ["", " ", "a" * 41, "bad/name", "emoji\U0001F600", "dot.name", "tab\tname"])
def test_bad_preset_names_are_400(live, name):
    from urllib.parse import quote

    status, _, _ = call(live.server_address[1], "PUT", "/api/presets/" + quote(name, safe=""), body=settings_body(0))
    assert status in (400, 404), name
    status, _, _ = call(live.server_address[1], "PUT", "/api/presets/" + quote(name, safe=""), body=settings_body(0))
    assert status != 200


def test_preset_name_is_trimmed_and_forty_characters_are_allowed(live):
    port = live.server_address[1]
    status, _, out = call(port, "PUT", "/api/presets/%20Night%20mode%20", body=settings_body(0))
    assert status == 200
    assert out["name"] == "Night mode"
    status, _, out = call(port, "PUT", "/api/presets/" + "a" * 40, body=settings_body(0))
    assert status == 200


def test_at_most_fifty_presets(live):
    port = live.server_address[1]
    for i in range(MAX_PRESETS):
        status, _, _ = call(port, "PUT", f"/api/presets/p{i:02d}", body=settings_body(0))
        assert status == 200, i
    status, _, out = call(port, "PUT", "/api/presets/extra", body=settings_body(0))
    assert status == 409
    assert "limit" in out["error"]


def test_store_refuses_bad_revisions_and_names_directly(state_env):
    store = Store(state_env)
    with pytest.raises(BadRequest):
        store.put_settings(True, defaults())
    with pytest.raises(BadRequest):
        store.put_preset("  ", 0, defaults())
    with pytest.raises(NotFound):
        store.get_preset("missing")
    with pytest.raises(Conflict):
        store.put_settings(7, defaults())


class _FakeWalConn:
    """Answers PRAGMA journal_mode; the WAL switch fails with the given errors before it succeeds."""

    def __init__(self, errors):
        self.errors = list(errors)
        self.switch_attempts = 0
        self.mode = "delete"

    def execute(self, sql):
        if sql == "PRAGMA journal_mode=WAL":
            self.switch_attempts += 1
            if self.errors:
                raise sqlite3.OperationalError(self.errors.pop(0))
            self.mode = "wal"
        return _FakeCursor((self.mode,))


class _FakeCursor:
    def __init__(self, row):
        self.row = row

    def fetchone(self):
        return self.row


def test_wal_switch_retries_disk_io_errors(monkeypatch):
    from server import store as store_mod

    monkeypatch.setattr(store_mod.time, "sleep", lambda s: None)
    conn = _FakeWalConn(["disk I/O error", "disk I/O error", "disk I/O error"])
    store_mod._enable_wal(conn)
    assert conn.mode == "wal"
    assert conn.switch_attempts == 4


def test_wal_switch_retries_locked_errors_as_before(monkeypatch):
    from server import store as store_mod

    monkeypatch.setattr(store_mod.time, "sleep", lambda s: None)
    conn = _FakeWalConn(["database is locked", "database table is locked"])
    store_mod._enable_wal(conn)
    assert conn.mode == "wal"


def test_wal_switch_gives_up_after_the_limit_and_other_errors_are_not_retried(monkeypatch):
    from server import store as store_mod

    monkeypatch.setattr(store_mod.time, "sleep", lambda s: None)
    conn = _FakeWalConn(["disk I/O error"] * 1000)
    with pytest.raises(store_mod.Unavailable):
        store_mod._enable_wal(conn)
    assert conn.switch_attempts == 400

    conn = _FakeWalConn(["no such table: x"])
    with pytest.raises(sqlite3.OperationalError):
        store_mod._enable_wal(conn)
    assert conn.switch_attempts == 1

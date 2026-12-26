"""SQLite store: settings, presets and their revisions.

Every operation opens its own connection, runs inside BEGIN IMMEDIATE (or a
single read transaction), and closes the connection again. Revisions are
compare-and-swap values checked inside the write transaction.
"""

import datetime
import json
import os
import re
import sqlite3
import time
from pathlib import Path

from . import faults, schema

SCHEMA_VERSION = 1
MAX_PRESETS = 50
MAX_REVISION = 2**53
DB_FILE_NAME = "wxll-hx.db"
MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"
NAME_RE = re.compile(r"^[A-Za-z0-9 _-]{1,40}$")


class StoreError(Exception):
    status = 500

    def __init__(self, message, payload=None):
        super().__init__(message)
        self.message = message
        self.payload = payload


class BadRequest(StoreError):
    status = 400


class NotFound(StoreError):
    status = 404


class Conflict(StoreError):
    status = 409


class Unavailable(StoreError):
    status = 503


class NewerDatabase(Unavailable):
    pass


def default_state_dir():
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        return Path(base) / "wxll-hx"
    return Path(os.path.expanduser("~")) / ".local" / "state" / "wxll-hx"


def _now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def check_revision(value):
    """Accept only a non-negative integer (not a bool) as a revision."""
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > MAX_REVISION:
        raise BadRequest("revision must be a whole number")
    return value


def normalize_name(raw):
    name = raw.strip()
    if not NAME_RE.match(name):
        raise BadRequest("preset names are 1 to 40 letters, digits, spaces, dashes or underscores")
    return name


def _validate(settings):
    try:
        return schema.validate_settings(settings)
    except schema.ValidationError as exc:
        raise BadRequest(str(exc)) from exc


def _migration_statements():
    text = (MIGRATIONS_DIR / "0001_initial.sql").read_text(encoding="utf-8")
    lines = [line for line in text.splitlines() if not line.lstrip().startswith("--")]
    return [part.strip() for part in "\n".join(lines).split(";") if part.strip()]


def _rollback(conn):
    if conn.in_transaction:
        conn.execute("ROLLBACK")


def _enable_wal(conn):
    """Switch to WAL, retrying while another process holds the database."""
    for _ in range(400):
        try:
            if str(conn.execute("PRAGMA journal_mode").fetchone()[0]).lower() == "wal":
                return
            conn.execute("PRAGMA journal_mode=WAL").fetchone()
        except sqlite3.OperationalError as exc:
            # Seen when several processes open a new database at once on Windows.
            message = str(exc).lower()
            if not ("locked" in message or "busy" in message or "disk i/o" in message):
                raise
        time.sleep(0.025)
    raise Unavailable("the database is busy")


def _user_version(conn):
    return conn.execute("PRAGMA user_version").fetchone()[0]


def ensure_schema(conn):
    """Create the schema once. The version is read again under the write lock."""
    version = _user_version(conn)
    if version > SCHEMA_VERSION:
        raise NewerDatabase("the database was written by a newer version of wxll.hx")
    if version == SCHEMA_VERSION:
        return
    _enable_wal(conn)
    try:
        conn.execute("BEGIN IMMEDIATE")
        version = _user_version(conn)
        if version > SCHEMA_VERSION:
            raise NewerDatabase("the database was written by a newer version of wxll.hx")
        if version == 0:
            for statement in _migration_statements():
                conn.execute(statement)
            conn.execute(
                "INSERT INTO settings (id, revision, data, updated_at) VALUES (1, 1, ?, ?)",
                (json.dumps(schema.validate_settings(schema.defaults()), sort_keys=True), _now()),
            )
            conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        conn.execute("COMMIT")
    except NewerDatabase:
        _rollback(conn)
        raise
    except sqlite3.Error as exc:
        _rollback(conn)
        raise Unavailable(f"the database could not be opened: {exc}") from exc


class Store:
    def __init__(self, state_dir):
        self.state_dir = Path(state_dir)
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.path = self.state_dir / DB_FILE_NAME

    def _connect(self):
        try:
            conn = sqlite3.connect(str(self.path), timeout=5.0, isolation_level=None)
        except sqlite3.Error as exc:
            raise Unavailable(f"the database could not be opened: {exc}") from exc
        try:
            conn.execute("PRAGMA busy_timeout=5000")
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA synchronous=FULL")
            ensure_schema(conn)
        except BaseException:
            conn.close()
            raise
        return conn

    def _run(self, work):
        conn = self._connect()
        try:
            return work(conn)
        except sqlite3.Error as exc:
            _rollback(conn)
            raise Unavailable(f"the database is unavailable: {exc}") from exc
        except StoreError:
            _rollback(conn)
            raise
        finally:
            conn.close()

    # ----- reads -------------------------------------------------------

    def health(self):
        def work(conn):
            row = conn.execute("SELECT revision FROM settings WHERE id = 1").fetchone()
            if row is None:
                raise Unavailable("the settings row is missing")
            return {"status": "ok", "schema": schema.SCHEMA_VERSION}

        return self._run(work)

    def get_state(self):
        def work(conn):
            conn.execute("BEGIN")
            try:
                row = conn.execute("SELECT revision, data FROM settings WHERE id = 1").fetchone()
                if row is None:
                    raise Unavailable("the settings row is missing")
                presets = [
                    {"name": name, "revision": rev, "updated_at": stamp}
                    for name, rev, stamp in conn.execute(
                        "SELECT name, revision, updated_at FROM presets ORDER BY name"
                    )
                ]
                conn.execute("COMMIT")
            except BaseException:
                _rollback(conn)
                raise
            return {"revision": row[0], "settings": schema.upgrade_stored(json.loads(row[1])), "presets": presets}

        return self._run(work)

    def get_preset(self, raw_name):
        name = normalize_name(raw_name)

        def work(conn):
            row = conn.execute(
                "SELECT revision, data, updated_at FROM presets WHERE name = ?", (name,)
            ).fetchone()
            if row is None:
                raise NotFound("no such preset")
            return {"name": name, "revision": row[0], "updated_at": row[2], "settings": schema.upgrade_stored(json.loads(row[1]))}

        return self._run(work)

    # ----- settings ----------------------------------------------------

    def put_settings(self, revision, settings):
        revision = check_revision(revision)
        clean = _validate(settings)
        stored = json.dumps(clean, sort_keys=True)

        def work(conn):
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT revision, data FROM settings WHERE id = 1").fetchone()
            if row is None:
                raise Unavailable("the settings row is missing")
            if row[0] != revision:
                raise Conflict(
                    "the settings changed in another window",
                    {"revision": row[0], "settings": schema.upgrade_stored(json.loads(row[1]))},
                )
            new_revision = row[0] + 1
            conn.execute(
                "UPDATE settings SET revision = ?, data = ?, updated_at = ? WHERE id = 1 AND revision = ?",
                (new_revision, stored, _now(), revision),
            )
            faults.hit("settings.before_commit")
            conn.execute("COMMIT")
            faults.hit("settings.after_commit")
            return {"revision": new_revision, "settings": clean}

        return self._run(work)

    # ----- presets -----------------------------------------------------

    def put_preset(self, raw_name, revision, settings):
        name = normalize_name(raw_name)
        revision = check_revision(revision)
        clean = _validate(settings)
        stored = json.dumps(clean, sort_keys=True)

        def work(conn):
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT revision FROM presets WHERE name = ?", (name,)).fetchone()
            current = row[0] if row else 0
            if revision != current:
                raise Conflict("the preset changed in another window", {"revision": current})
            stamp = _now()
            if row is None:
                count = conn.execute("SELECT COUNT(*) FROM presets").fetchone()[0]
                if count >= MAX_PRESETS:
                    raise Conflict(f"there is a limit of {MAX_PRESETS} presets", {"revision": 0})
                new_revision = 1
                conn.execute(
                    "INSERT INTO presets (name, revision, data, updated_at) VALUES (?, ?, ?, ?)",
                    (name, new_revision, stored, stamp),
                )
            else:
                new_revision = current + 1
                conn.execute(
                    "UPDATE presets SET revision = ?, data = ?, updated_at = ? WHERE name = ? AND revision = ?",
                    (new_revision, stored, stamp, name, current),
                )
            faults.hit("preset.before_commit")
            conn.execute("COMMIT")
            return {"name": name, "revision": new_revision, "updated_at": stamp}

        return self._run(work)

    def apply_preset(self, raw_name, revision):
        name = normalize_name(raw_name)
        revision = check_revision(revision)

        def work(conn):
            conn.execute("BEGIN IMMEDIATE")
            srow = conn.execute("SELECT revision, data FROM settings WHERE id = 1").fetchone()
            if srow is None:
                raise Unavailable("the settings row is missing")
            if srow[0] != revision:
                raise Conflict(
                    "the settings changed in another window",
                    {"revision": srow[0], "settings": schema.upgrade_stored(json.loads(srow[1]))},
                )
            prow = conn.execute("SELECT data FROM presets WHERE name = ?", (name,)).fetchone()
            if prow is None:
                raise NotFound("no such preset")
            new_revision = srow[0] + 1
            conn.execute(
                "UPDATE settings SET revision = ?, data = ?, updated_at = ? WHERE id = 1 AND revision = ?",
                (new_revision, prow[0], _now(), revision),
            )
            faults.hit("apply.before_commit")
            conn.execute("COMMIT")
            return {"revision": new_revision, "settings": schema.upgrade_stored(json.loads(prow[0]))}

        return self._run(work)

    def delete_preset(self, raw_name, revision):
        name = normalize_name(raw_name)
        revision = check_revision(revision)

        def work(conn):
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT revision FROM presets WHERE name = ?", (name,)).fetchone()
            if row is None:
                raise NotFound("no such preset")
            if row[0] != revision:
                raise Conflict("the preset changed in another window", {"revision": row[0]})
            conn.execute("DELETE FROM presets WHERE name = ? AND revision = ?", (name, revision))
            conn.execute("COMMIT")
            return {"deleted": name}

        return self._run(work)

"""HTTP layer: routes, host and origin checks, headers, static files, JSON answers."""

import json
import os
import re
import sys
import traceback
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import schema
from .store import BadRequest, Store, StoreError, check_revision
from .vendor import PROJECT_ROOT, make_verifier

APP_DIR = PROJECT_ROOT / "app"
MAX_BODY = 16 * 1024
DRAIN_LIMIT = 1024 * 1024  # unread bodies up to this size are discarded so the answer arrives
WRITE_METHODS = ("PUT", "POST", "DELETE")

CSP = (
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; "
    "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; "
    "worker-src 'self' blob:; object-src 'none'; base-uri 'none'; "
    "frame-ancestors 'none'; form-action 'none'"
)
SECURITY_HEADERS = (
    ("Content-Security-Policy", CSP),
    ("X-Content-Type-Options", "nosniff"),
    ("Referrer-Policy", "no-referrer"),
    ("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()"),
)
MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".wasm": "application/wasm",
    ".glsl": "text/plain; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".task": "application/octet-stream",
}
_DECIMAL = re.compile(r"^[0-9]{1,16}$")


class HttpError(Exception):
    def __init__(self, status, message, headers=()):
        super().__init__(message)
        self.status = status
        self.message = message
        self.headers = tuple(headers)


def _reject_constant(name):
    raise ValueError(f"{name} is not allowed in JSON")


class App:
    """Shared state for every request: the store, the vendor checks and the port."""

    def __init__(self, store, verifier, port, app_dir=APP_DIR):
        self.store = store
        self.verifier = verifier
        self.port = port
        self.app_dir = Path(app_dir).resolve()
        self.hosts = (f"127.0.0.1:{port}", f"localhost:{port}")


def _route(path):
    """Return (name, allowed methods, params) for a path, or None."""
    if path == "/healthz":
        return "healthz", ("GET",), {}
    if path == "/api/state":
        return "state", ("GET",), {}
    if path == "/api/settings":
        return "put_settings", ("PUT",), {}
    match = re.match(r"^/api/presets/([^/]+)/apply$", path)
    if match:
        return "apply", ("POST",), {"name": urllib.parse.unquote(match.group(1))}
    match = re.match(r"^/api/presets/([^/]+)$", path)
    if match:
        return "preset", ("GET", "PUT", "DELETE"), {"name": urllib.parse.unquote(match.group(1))}
    if path == "/":
        return "index", ("GET",), {}
    if path.startswith("/app/") and len(path) > 5:
        return "static", ("GET",), {"rel": urllib.parse.unquote(path[5:])}
    if path.startswith("/vendor/") and len(path) > 8:
        return "vendor", ("GET",), {"rel": urllib.parse.unquote(path[8:])}
    return None


def _safe_join(root, rel):
    """Map a relative URL path under root, refusing anything that is not a plain file inside it."""
    if not rel or "\\" in rel or "\0" in rel or rel.startswith("/"):
        return None
    parts = rel.split("/")
    if any(part in ("", ".", "..") for part in parts):
        return None
    target = root.joinpath(*parts)
    try:
        resolved = target.resolve(strict=True)
        resolved.relative_to(root)
    except (OSError, ValueError):
        return None
    return resolved if resolved.is_file() else None


def _parse_json_object(raw):
    try:
        data = json.loads(raw.decode("utf-8"), parse_constant=_reject_constant)
    except (UnicodeDecodeError, ValueError, RecursionError) as exc:
        raise BadRequest("the body must be JSON") from exc
    if not isinstance(data, dict):
        raise BadRequest("the body must be a JSON object")
    return data


class Handler(BaseHTTPRequestHandler):
    server_version = "wxll-hx"
    sys_version = ""
    timeout = 10  # socket timeout in seconds, so a stalled client cannot hold a thread
    _body_read = False

    def log_message(self, format, *args):  # keep test and console output quiet
        pass

    def do_GET(self):
        self._dispatch("GET")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_POST(self):
        self._dispatch("POST")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def do_HEAD(self):
        self._dispatch("HEAD")

    def do_OPTIONS(self):
        self._dispatch("OPTIONS")

    def do_PATCH(self):
        self._dispatch("PATCH")

    # ----- dispatch ----------------------------------------------------

    def _dispatch(self, method):
        app = self.server.app
        try:
            self._check_host(app)
            parts = urllib.parse.urlsplit(self.path)
            route = _route(parts.path)
            if route is None:
                raise HttpError(404, "not found")
            name, allowed, params = route
            if method not in allowed:
                raise HttpError(405, "method not allowed", [("Allow", ", ".join(allowed))])
            if method in WRITE_METHODS:
                self._check_origin(app)
                self._check_json_type()
            query = urllib.parse.parse_qs(parts.query, keep_blank_values=True, max_num_fields=20)
            handler = getattr(self, f"_h_{name}")
            status, body, ctype, extra, cache = handler(app, method, params, query)
            self._send(status, body, ctype, extra, cache, head=(method == "HEAD"))
        except HttpError as exc:
            self._drain()
            self._send_error(exc.status, exc.message, exc.headers, method)
        except StoreError as exc:
            self._drain()
            payload = {"error": exc.message}
            if exc.payload:
                payload.update(exc.payload)
            self._send_json(exc.status, payload, method=method)
        except Exception:  # never leak a traceback to the page
            sys.stderr.write(traceback.format_exc())
            self._drain()
            self._send_error(500, "internal error", (), method)

    def _drain(self):
        """Read a small unread body so that the answer reaches the client before the socket closes."""
        if self._body_read:
            return
        length = self.headers.get("Content-Length", "")
        if not _DECIMAL.match(length.strip()) or int(length) > DRAIN_LIMIT:
            return
        remaining = int(length)
        try:
            while remaining > 0:
                chunk = self.rfile.read(min(remaining, 65536))
                if not chunk:
                    break
                remaining -= len(chunk)
        except OSError:
            pass

    def _check_host(self, app):
        host = self.headers.get("Host", "")
        if host not in app.hosts:
            raise HttpError(403, "the host name is not allowed")

    def _check_origin(self, app):
        origin = self.headers.get("Origin")
        if origin is None:
            return
        if origin != "http://" + self.headers.get("Host", ""):
            raise HttpError(403, "cross-origin writes are not allowed")

    def _check_json_type(self):
        ctype = self.headers.get("Content-Type", "")
        if ctype.split(";")[0].strip().lower() != "application/json":
            raise HttpError(415, "writes must be sent as application/json")

    def _read_body(self):
        length = self.headers.get("Content-Length")
        if length is None or not _DECIMAL.match(length.strip()):
            raise HttpError(400, "a Content-Length header is required")
        size = int(length)
        if size > MAX_BODY:
            raise HttpError(413, "the body is too large")
        self._body_read = True
        return self.rfile.read(size) if size else b""

    def _json_body(self):
        return _parse_json_object(self._read_body())

    def _revision_query(self, query):
        values = query.get("revision")
        if not values or len(values) != 1 or not _DECIMAL.match(values[0]):
            raise BadRequest("the revision query parameter is required")
        return check_revision(int(values[0]))

    # ----- handlers: each returns (status, body, ctype, headers, cache) -----

    def _h_healthz(self, app, method, params, query):
        return 200, app.store.health(), None, (), "no-store"

    def _h_state(self, app, method, params, query):
        state = app.store.get_state()
        state["schema"] = schema.schema_list()
        state["vendor"] = app.verifier.report()
        return 200, state, None, (), "no-store"

    def _h_put_settings(self, app, method, params, query):
        body = self._json_body()
        if set(body) != {"revision", "settings"}:
            raise BadRequest("the body needs exactly revision and settings")
        return 200, app.store.put_settings(body["revision"], body["settings"]), None, (), "no-store"

    def _h_preset(self, app, method, params, query):
        name = params["name"]
        if method == "GET":
            return 200, app.store.get_preset(name), None, (), "no-store"
        if method == "PUT":
            body = self._json_body()
            if set(body) != {"revision", "settings"}:
                raise BadRequest("the body needs exactly revision and settings")
            return 200, app.store.put_preset(name, body["revision"], body["settings"]), None, (), "no-store"
        return 200, app.store.delete_preset(name, self._revision_query(query)), None, (), "no-store"

    def _h_apply(self, app, method, params, query):
        body = self._json_body()
        if set(body) != {"revision"}:
            raise BadRequest("the body needs exactly revision")
        return 200, app.store.apply_preset(params["name"], body["revision"]), None, (), "no-store"

    def _h_index(self, app, method, params, query):
        return self._file_answer(app.app_dir / "index.html", "static")

    def _h_static(self, app, method, params, query):
        target = _safe_join(app.app_dir, params["rel"])
        if target is None:
            raise HttpError(404, "not found")
        return self._file_answer(target, "static")

    def _h_vendor(self, app, method, params, query):
        rel = params["rel"]
        verifier = app.verifier
        if verifier.manifest_error is not None:
            raise HttpError(503, "the vendor files are not available")
        if rel not in verifier.entries:
            raise HttpError(404, "not found")
        if verifier.check(rel) != "ok":
            raise HttpError(503, "the vendor file is missing or changed")
        target = verifier.files_dir.joinpath(*rel.split("/"))
        if not target.is_file():
            raise HttpError(503, "the vendor file is missing or changed")
        return self._file_answer(target, "vendor")

    def _file_answer(self, target, kind):
        if not target.is_file():
            raise HttpError(404, "not found")
        data = target.read_bytes()
        ctype = MIME.get(target.suffix.lower(), "application/octet-stream")
        return 200, data, ctype, (), "no-cache"

    # ----- output ------------------------------------------------------

    def _send(self, status, body, ctype, extra, cache, head=False):
        if isinstance(body, (dict, list)):
            data = json.dumps(body, separators=(",", ":")).encode("utf-8")
            ctype = "application/json; charset=utf-8"
        else:
            data = body
        self.send_response(status)
        for key, value in SECURITY_HEADERS:
            self.send_header(key, value)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache or "no-store")
        for key, value in extra:
            self.send_header(key, value)
        self.send_header("Connection", "close")
        self.end_headers()
        if not head:
            self.wfile.write(data)

    def _send_json(self, status, payload, method="GET"):
        self._send(status, payload, None, (), "no-store", head=(method == "HEAD"))

    def _send_error(self, status, message, headers, method):
        self._send(status, {"error": message}, None, headers, "no-store", head=(method == "HEAD"))


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"


def make_server(port, state_dir, app_dir=APP_DIR, manifest_path=None, files_dir=None):
    """Create the HTTP server bound to 127.0.0.1. Port 0 picks a free port."""
    from .vendor import FILES_DIR, MANIFEST_PATH

    store = Store(state_dir)
    store._connect().close()  # opens the database and creates the schema, or raises
    httpd = Server(("127.0.0.1", port), Handler)
    actual = httpd.server_address[1]
    verifier = make_verifier(manifest_path or MANIFEST_PATH, files_dir or FILES_DIR)
    httpd.app = App(store, verifier, actual, app_dir=app_dir)
    return httpd

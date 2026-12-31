"""Vendor files: the manifest and the SHA-256 checks that gate every served file.

A file is served only when its path is listed in vendor/manifest.json and its
bytes match the recorded size and SHA-256. The check runs the first time a file
is served and again whenever its size or modification time changes.
"""

import hashlib
import json
import os
import threading
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
VENDOR_DIR = PROJECT_ROOT / "vendor"
MANIFEST_PATH = VENDOR_DIR / "manifest.json"
FILES_DIR = VENDOR_DIR / "files"
CHUNK = 1 << 16
_HEX = set("0123456789abcdef")


class ManifestError(Exception):
    pass


def is_safe_relative(path):
    if not isinstance(path, str) or not path or len(path) > 200:
        return False
    if path.startswith("/") or "\\" in path or ":" in path or "\0" in path:
        return False
    parts = path.split("/")
    return all(part not in ("", ".", "..") for part in parts)


def load_manifest(path=MANIFEST_PATH):
    """Return {served_path: {"size": int, "sha256": str}}. Raises ManifestError."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ManifestError(f"the vendor manifest cannot be read: {exc}") from exc
    files = data.get("files") if isinstance(data, dict) else None
    if not isinstance(files, list):
        raise ManifestError("the vendor manifest has no file list")
    entries = {}
    for item in files:
        if not isinstance(item, dict):
            raise ManifestError("a vendor manifest entry is not an object")
        rel = item.get("path")
        size = item.get("size")
        digest = item.get("sha256")
        if not is_safe_relative(rel):
            raise ManifestError(f"unsafe vendor path {rel!r}")
        if isinstance(size, bool) or not isinstance(size, int) or size < 0:
            raise ManifestError(f"bad size for {rel}")
        if not isinstance(digest, str) or len(digest) != 64 or not set(digest) <= _HEX:
            raise ManifestError(f"bad sha256 for {rel}")
        if rel in entries:
            raise ManifestError(f"duplicate vendor path {rel}")
        entries[rel] = {"size": size, "sha256": digest}
    return entries


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(CHUNK), b""):
            digest.update(block)
    return digest.hexdigest()


class Verifier:
    """Checks files under vendor/files against the manifest, with a size and mtime cache."""

    def __init__(self, entries, files_dir=FILES_DIR, manifest_error=None):
        self.entries = entries
        self.files_dir = Path(files_dir)
        self.manifest_error = manifest_error
        self._cache = {}
        self._lock = threading.Lock()

    def resolve_path(self, rel):
        """Return the resolved file path inside files_dir, or None if missing or escaping files_dir."""
        if not is_safe_relative(rel):
            return None
        root = self.files_dir.resolve()
        candidate = self.files_dir.joinpath(*rel.split("/"))
        try:
            resolved = candidate.resolve(strict=True)
            resolved.relative_to(root)
        except (OSError, ValueError):
            return None
        return resolved if resolved.is_file() else None

    def check(self, rel):
        """Return "ok", "missing" or "tampered" for one manifest path."""
        entry = self.entries[rel]
        target = self.resolve_path(rel)
        if target is None:
            return "missing"
        try:
            st = os.stat(target)
        except OSError:
            return "missing"
        if not os.path.isfile(target):
            return "missing"
        key = (st.st_size, st.st_mtime_ns)
        with self._lock:
            cached = self._cache.get(rel)
            if cached is not None and cached[0] == key:
                return cached[1]
        if st.st_size != entry["size"]:
            status = "tampered"
        elif sha256_file(target) == entry["sha256"]:
            status = "ok"
        else:
            status = "tampered"
        with self._lock:
            self._cache[rel] = (key, status)
        return status

    def report(self):
        """The status block sent in GET /api/state."""
        if self.manifest_error is not None:
            return {"status": "missing", "files": []}
        problems = {}
        for rel in sorted(self.entries):
            status = self.check(rel)
            if status != "ok":
                problems[rel] = status
        if not problems:
            overall = "ok"
        elif "missing" in problems.values():
            overall = "missing"
        else:
            overall = "tampered"
        return {"status": overall, "files": sorted(problems)}


def make_verifier(manifest_path=MANIFEST_PATH, files_dir=FILES_DIR):
    try:
        return Verifier(load_manifest(manifest_path), files_dir)
    except ManifestError as exc:
        return Verifier({}, files_dir, manifest_error=str(exc))

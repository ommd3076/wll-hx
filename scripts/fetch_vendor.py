#!/usr/bin/env python3
"""Fill vendor/files from the pinned sources listed in vendor/manifest.json.

  python scripts/fetch_vendor.py           download what is missing or wrong, then verify
  python scripts/fetch_vendor.py --check  verify only, no network

Rules: HTTPS only, only the hosts named below (redirects included), a size limit
equal to the manifest size, integrity (sha512) and SHA-256 checks before anything
is written, a temporary file that is fsynced and then renamed over the target.
Safe to run again: files that already match are left alone.
Standard library only.
"""

import argparse
import base64
import hashlib
import json
import os
import sys
import tarfile
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from server import faults  # noqa: E402  (fault points for the crash tests)
from server.vendor import is_safe_relative  # noqa: E402

MANIFEST = ROOT / "vendor" / "manifest.json"
FILES_DIR = ROOT / "vendor" / "files"
ALLOWED_HOSTS = ("registry.npmjs.org", "storage.googleapis.com")
CHUNK = 1 << 16
TIMEOUT = 120


class FetchError(Exception):
    pass


def _check_url(url):
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.hostname not in ALLOWED_HOSTS:
        raise FetchError(f"refusing to fetch from {url}")


class _SafeRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _check_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_OPENER = urllib.request.build_opener(_SafeRedirects)


def load_manifest():
    try:
        data = json.loads(MANIFEST.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise FetchError(f"cannot read {MANIFEST}: {exc}") from exc
    sources = data.get("sources", {})
    files = data.get("files", [])
    seen = set()
    for item in files:
        rel = item.get("path")
        if not is_safe_relative(rel) or rel in seen:
            raise FetchError(f"bad or duplicate path in manifest: {rel!r}")
        seen.add(rel)
        if item.get("source") not in sources:
            raise FetchError(f"{rel} names an unknown source")
        if not isinstance(item.get("size"), int) or len(item.get("sha256", "")) != 64:
            raise FetchError(f"{rel} needs an integer size and a sha256")
    return sources, files


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def file_problem(path, size, digest):
    """None when the file matches, otherwise a short reason."""
    if not path.is_file():
        return "missing"
    if path.stat().st_size != size:
        return "wrong size"
    with open(path, "rb") as handle:
        actual = hashlib.sha256(handle.read()).hexdigest()
    return None if actual == digest else "wrong sha256"


def download(url, size, target):
    """Stream url into target, enforcing the size limit and returning (sha256, sha512) hex digests."""
    _check_url(url)
    request = urllib.request.Request(url, headers={"User-Agent": "wxll-hx-fetch/1"})
    sha256 = hashlib.sha256()
    sha512 = hashlib.sha512()
    total = 0
    with _OPENER.open(request, timeout=TIMEOUT) as response, open(target, "wb") as out:
        if response.status != 200:
            raise FetchError(f"{url} answered {response.status}")
        while True:
            block = response.read(CHUNK)
            if not block:
                break
            total += len(block)
            if total > size:
                raise FetchError(f"{url} is larger than the manifest size {size}")
            sha256.update(block)
            sha512.update(block)
            out.write(block)
        out.flush()
        os.fsync(out.fileno())
    if total != size:
        raise FetchError(f"{url} is {total} bytes, the manifest says {size}")
    return sha256.hexdigest(), sha512.hexdigest()


def write_verified(target, data, size, digest):
    """Write data to a temporary file, check it, then rename it over target."""
    target.parent.mkdir(parents=True, exist_ok=True)
    for stale in target.parent.glob(f".{target.name}.*.tmp"):
        stale.unlink()
    temp = target.with_name(f".{target.name}.{os.getpid()}.tmp")
    with open(temp, "xb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    if len(data) != size or sha256_bytes(data) != digest:
        temp.unlink()
        raise FetchError(f"{target.name} failed its size or sha256 check")
    faults.hit("vendor.after_temp_write")
    faults.hit("vendor.before_rename")
    os.replace(temp, target)
    if os.name != "nt":
        dir_fd = os.open(target.parent, os.O_RDONLY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)


def fetch_source(name, source, wanted, workdir):
    """Download one source and write every wanted file that comes from it."""
    print(f"fetching {name}: {source['url']}")
    downloaded = Path(workdir) / f"{name}.bin"
    sha256_hex, sha512_hex = download(source["url"], source["size"], downloaded)
    if source.get("sha256") and sha256_hex != source["sha256"]:
        raise FetchError(f"{name} sha256 differs from the manifest")
    integrity = source.get("integrity")
    if integrity and integrity != "sha512-" + base64.b64encode(bytes.fromhex(sha512_hex)).decode("ascii"):
        raise FetchError(f"{name} integrity differs from the registry value in the manifest")
    if source.get("integrity") is None and source.get("url", "").startswith("https://registry.npmjs.org/"):
        raise FetchError(f"{name} has no integrity value")

    for item in wanted:
        target = FILES_DIR.joinpath(*item["path"].split("/"))
        if "member" in item:
            with tarfile.open(downloaded, "r:gz") as archive:
                try:
                    member = archive.getmember(item["member"])
                except KeyError as exc:
                    raise FetchError(f"{item['member']} is not in the package") from exc
                if not member.isreg():
                    raise FetchError(f"{item['member']} is not a regular file")
                if member.size != item["size"]:
                    raise FetchError(f"{item['member']} is {member.size} bytes, the manifest says {item['size']}")
                extracted = archive.extractfile(member)
                if extracted is None:
                    raise FetchError(f"{item['member']} could not be read from the package")
                with extracted:
                    data = extracted.read(item["size"] + 1)
                if len(data) != item["size"]:
                    raise FetchError(f"{item['member']} exceeded the manifest size {item['size']}")
        else:
            data = downloaded.read_bytes()
        write_verified(target, data, item["size"], item["sha256"])
        print(f"  wrote {item['path']} ({item['size']} bytes)")


def run(check_only):
    sources, files = load_manifest()
    problems = []
    todo = {}
    for item in files:
        target = FILES_DIR.joinpath(*item["path"].split("/"))
        problem = file_problem(target, item["size"], item["sha256"])
        if problem:
            problems.append((item["path"], problem))
            todo.setdefault(item["source"], []).append(item)
        else:
            print(f"ok {item['path']} ({item['size']} bytes)")

    if check_only:
        for path, problem in problems:
            print(f"{problem}: {path}")
        return 0 if not problems else 1

    if todo:
        with tempfile.TemporaryDirectory(prefix="wxll-vendor-") as workdir:
            for name, wanted in todo.items():
                fetch_source(name, sources[name], wanted, workdir)
    remaining = []
    for item in files:
        target = FILES_DIR.joinpath(*item["path"].split("/"))
        problem = file_problem(target, item["size"], item["sha256"])
        if problem:
            remaining.append(f"{problem}: {item['path']}")
    for line in remaining:
        print(line, file=sys.stderr)
    if remaining:
        return 1
    print(f"vendor files complete: {len(files)} files")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--check", action="store_true", help="verify only, do not download")
    args = parser.parse_args(argv)
    try:
        return run(args.check)
    except FetchError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

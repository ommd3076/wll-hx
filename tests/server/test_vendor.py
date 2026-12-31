"""Vendor checks: tampered, missing, and changed files; manifest validation; fetch script rules."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import ROOT, call
from server.app import make_server
from server.vendor import ManifestError, is_safe_relative, load_manifest, sha256_file

sys.path.insert(0, str(ROOT / "scripts"))
import fetch_vendor  # noqa: E402

CONTENT = b"console.log('vendor');\n"


def _make_vendor(tmp_path, content=CONTENT, path="lib/tool.js"):
    files = tmp_path / "vendor-files"
    target = files.joinpath(*path.split("/"))
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(content)
    manifest = tmp_path / "manifest.json"
    manifest.write_text(
        json.dumps({"files": [{"path": path, "size": len(CONTENT), "sha256": __import__("hashlib").sha256(CONTENT).hexdigest()}]}),
        encoding="utf-8",
    )
    return manifest, files, target


@pytest.fixture
def vendor_server(state_env, tmp_path):
    manifest, files, target = _make_vendor(tmp_path)
    httpd = make_server(0, state_env, manifest_path=manifest, files_dir=files)
    import threading

    threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    try:
        yield httpd, target
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_good_file_is_served_with_its_type(vendor_server):
    httpd, target = vendor_server
    status, headers, body = call(httpd.server_address[1], "GET", "/vendor/lib/tool.js")
    assert status == 200
    assert body == CONTENT
    assert headers["content-type"].startswith("text/javascript")
    assert headers["cache-control"] == "no-cache"


def test_same_size_tampering_is_refused_then_recovers(vendor_server):
    httpd, target = vendor_server
    port = httpd.server_address[1]
    assert call(port, "GET", "/vendor/lib/tool.js")[0] == 200
    altered = bytes(b ^ 1 for b in CONTENT)
    assert len(altered) == len(CONTENT)
    target.write_bytes(altered)
    os.utime(target, (1_700_000_001, 1_700_000_001))
    status, _, _ = call(port, "GET", "/vendor/lib/tool.js")
    assert status == 503
    _, _, state = call(port, "GET", "/api/state")
    assert state["vendor"] == {"status": "tampered", "files": ["lib/tool.js"]}
    target.write_bytes(CONTENT)
    os.utime(target, (1_700_000_003, 1_700_000_003))
    assert call(port, "GET", "/vendor/lib/tool.js")[0] == 200


def test_size_change_is_refused(vendor_server):
    httpd, target = vendor_server
    target.write_bytes(CONTENT + b"//")
    status, _, _ = call(httpd.server_address[1], "GET", "/vendor/lib/tool.js")
    assert status == 503


def test_missing_file_is_503_and_reported_missing(vendor_server):
    httpd, target = vendor_server
    port = httpd.server_address[1]
    target.unlink()
    assert call(port, "GET", "/vendor/lib/tool.js")[0] == 503
    _, _, state = call(port, "GET", "/api/state")
    assert state["vendor"]["status"] == "missing"


def test_paths_outside_the_manifest_are_404(vendor_server):
    httpd, _ = vendor_server
    port = httpd.server_address[1]
    for path in ["/vendor/lib", "/vendor/lib/other.js", "/vendor/../manifest.json", "/vendor/lib%2Ftool.js/../../x"]:
        assert call(port, "GET", path)[0] == 404, path


def test_unreadable_manifest_makes_vendor_unavailable(state_env, tmp_path):
    bad = tmp_path / "manifest.json"
    bad.write_text("{not json", encoding="utf-8")
    httpd = make_server(0, state_env, manifest_path=bad, files_dir=tmp_path)
    import threading

    threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    try:
        port = httpd.server_address[1]
        assert call(port, "GET", "/vendor/anything.js")[0] == 503
        _, _, state = call(port, "GET", "/api/state")
        assert state["vendor"]["status"] == "missing"
    finally:
        httpd.shutdown()
        httpd.server_close()


@pytest.mark.parametrize("path", ["../x", "/abs", "a\\b", "C:x", "a//b", "a/./b", "a/../b", "", "a\x00b"])
def test_manifest_rejects_unsafe_paths(tmp_path, path):
    manifest = tmp_path / "m.json"
    manifest.write_text(json.dumps({"files": [{"path": path, "size": 1, "sha256": "0" * 64}]}), encoding="utf-8")
    with pytest.raises(ManifestError):
        load_manifest(manifest)
    assert is_safe_relative(path) is False


def test_manifest_rejects_bad_hashes_and_sizes(tmp_path):
    for entry in [
        {"path": "a.js", "size": 1, "sha256": "XYZ"},
        {"path": "a.js", "size": -1, "sha256": "0" * 64},
        {"path": "a.js", "size": True, "sha256": "0" * 64},
    ]:
        manifest = tmp_path / "m.json"
        manifest.write_text(json.dumps({"files": [entry]}), encoding="utf-8")
        with pytest.raises(ManifestError):
            load_manifest(manifest)


def test_real_manifest_lists_the_pinned_files():
    entries = load_manifest(ROOT / "vendor" / "manifest.json")
    assert set(entries) == {
        "tasks-vision/vision_bundle.mjs",
        "tasks-vision/wasm/vision_wasm_internal.js",
        "tasks-vision/wasm/vision_wasm_internal.wasm",
        "tasks-vision/LICENSE",
        "models/face_landmarker.task",
    }


def test_fetch_refuses_plain_http_and_other_hosts():
    for url in ["http://registry.npmjs.org/x.tgz", "https://example.com/x", "ftp://registry.npmjs.org/x"]:
        with pytest.raises(fetch_vendor.FetchError):
            fetch_vendor._check_url(url)
    fetch_vendor._check_url("https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-1.5.0.tgz")
    fetch_vendor._check_url("https://storage.googleapis.com/mediapipe-models/x.task")


def test_write_verified_refuses_a_wrong_hash_and_leaves_no_file(tmp_path):
    target = tmp_path / "out.bin"
    with pytest.raises(fetch_vendor.FetchError):
        fetch_vendor.write_verified(target, b"abc", 3, "0" * 64)
    assert not target.exists()
    assert list(tmp_path.glob(".out.bin.*.tmp")) == []


@pytest.mark.parametrize("point", ["vendor.after_temp_write", "vendor.before_rename"])
def test_crash_during_vendor_write_keeps_old_file_and_recovers(tmp_path, point):
    """A crash at either point leaves the old file intact; the next run removes the stale temp file."""
    old = b"old contents"
    target = tmp_path / "lib.js"
    target.write_bytes(old)
    data = b"new contents, verified"
    digest = __import__("hashlib").sha256(data).hexdigest()
    script = (
        "import sys, pathlib; sys.path.insert(0, sys.argv[1]); import fetch_vendor as f;"
        "f.write_verified(pathlib.Path(sys.argv[2]), open(sys.argv[3], 'rb').read(), int(sys.argv[4]), sys.argv[5])"
    )
    payload = tmp_path / "payload.bin"
    payload.write_bytes(data)
    env = dict(os.environ, WXLL_FAULT_POINT=point)
    result = subprocess.run(
        [sys.executable, "-c", script, str(ROOT / "scripts"), str(target), str(payload), str(len(data)), digest],
        env=env,
        capture_output=True,
        timeout=60,
    )
    assert result.returncode == 86, result.stderr
    assert target.read_bytes() == old
    stale = list(tmp_path.glob(".lib.js.*.tmp"))
    assert len(stale) == 1
    env.pop("WXLL_FAULT_POINT")
    result = subprocess.run(
        [sys.executable, "-c", script, str(ROOT / "scripts"), str(target), str(payload), str(len(data)), digest],
        env=env,
        capture_output=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    assert target.read_bytes() == data
    assert list(tmp_path.glob(".lib.js.*.tmp")) == []


def test_tampered_file_on_disk_is_detected_by_sha256(tmp_path):
    target = tmp_path / "f.bin"
    target.write_bytes(b"abc")
    assert sha256_file(target) != __import__("hashlib").sha256(b"abd").hexdigest()
    assert fetch_vendor.file_problem(target, 3, __import__("hashlib").sha256(b"abd").hexdigest()) == "wrong sha256"
    assert fetch_vendor.file_problem(tmp_path / "none", 3, "0" * 64) == "missing"


def test_fetch_check_mode_reports_the_repo_state_without_network():
    result = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "fetch_vendor.py"), "--check"],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "vendor files complete" not in result.stderr


def test_vendor_resolve_refuses_symlink_outside_files_dir(tmp_path):
    from server.vendor import Verifier

    files_dir = tmp_path / "files"
    files_dir.mkdir()
    outside = tmp_path / "secret.js"
    outside.write_bytes(CONTENT)
    link = files_dir / "escape.js"
    try:
        os.symlink(outside, link)
    except OSError:
        pytest.skip("symlinks require elevated privileges on this OS")

    digest = __import__("hashlib").sha256(CONTENT).hexdigest()
    verifier = Verifier({"escape.js": {"size": len(CONTENT), "sha256": digest}}, files_dir=files_dir)
    assert verifier.resolve_path("escape.js") is None
    assert verifier.check("escape.js") == "missing"


def test_fetch_source_rejects_oversized_tar_member(tmp_path, monkeypatch):
    import hashlib
    import io
    import tarfile

    payload = b"x" * 64
    archive_buf = io.BytesIO()
    with tarfile.open(fileobj=archive_buf, mode="w:gz") as tar:
        info = tarfile.TarInfo(name="pkg/tool.js")
        info.size = len(payload)
        tar.addfile(info, io.BytesIO(payload))
    raw_tar = archive_buf.getvalue()
    sha256_hex = hashlib.sha256(raw_tar).hexdigest()
    sha512_hex = hashlib.sha512(raw_tar).hexdigest()

    def fake_download(url, size, target):
        Path(target).write_bytes(raw_tar)
        return sha256_hex, sha512_hex

    monkeypatch.setattr(fetch_vendor, "download", fake_download)
    monkeypatch.setattr(fetch_vendor, "FILES_DIR", tmp_path / "out")

    source = {"url": "https://example.invalid/pkg.tgz", "size": len(raw_tar), "sha256": sha256_hex}
    wanted = [{"path": "lib/tool.js", "member": "pkg/tool.js", "size": 10, "sha256": "0" * 64}]
    with pytest.raises(fetch_vendor.FetchError, match="bytes, the manifest says 10"):
        fetch_vendor.fetch_source("pkg", source, wanted, tmp_path)

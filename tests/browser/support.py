"""Helpers for the browser tests: the server process, fake camera clips, and PNG pixel reading.

Only the standard library is used here (plus Playwright in the tests themselves).
"""

import re
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class ServerProcess:
    """A server started by these tests. stop() ends only this process."""

    def __init__(self, state_dir, port=0):
        self.state_dir = Path(state_dir)
        self.port = port
        self.proc = None

    @property
    def url(self):
        return f"http://127.0.0.1:{self.port}"

    def start(self):
        if self.proc is not None and self.proc.poll() is None:
            raise RuntimeError("the server is already running")
        self.proc = subprocess.Popen(
            [sys.executable, "-m", "server", "--port", str(self.port), "--state-dir", str(self.state_dir)],
            cwd=str(ROOT),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        line = self.proc.stdout.readline()
        match = re.search(r"127\.0\.0\.1:(\d+)", line or "")
        if not match:
            err = self.proc.stderr.read() if self.proc.poll() is not None else ""
            self.stop()
            raise RuntimeError(f"the server did not start: {line!r} {err[:400]}")
        self.port = int(match.group(1))
        self._wait_ready()
        return self

    def _wait_ready(self):
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(self.url + "/healthz", timeout=2) as res:
                    if res.status == 200:
                        return
            except (urllib.error.URLError, OSError):
                time.sleep(0.1)
        raise RuntimeError("the server did not answer /healthz")

    def stop(self):
        if self.proc is None:
            return
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=10)
        self.proc = None

    def running(self):
        return self.proc is not None and self.proc.poll() is None


def api(url, method="GET", body=None, headers=None):
    """Plain HTTP call from the test (not from the page). Returns (status, parsed JSON)."""
    import json

    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return res.status, json.loads(res.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as err:
        text = err.read().decode("utf-8") or "{}"
        return err.code, json.loads(text)


def write_y4m(path, width=640, height=360, frames=1):
    """A still picture for the fake camera: mid-tones (so every effect shows marks), a lighter disc and a dark bar.

    One frame means the camera shows the same picture every time, so two pages can be compared.
    """
    path = Path(path)
    header = f"YUV4MPEG2 W{width} H{height} F30:1 Ip A1:1 C420jpeg\n".encode("ascii")
    cw, ch = width // 2, height // 2
    cx, cy, radius = width * 0.6, height * 0.45, min(width, height) * 0.22
    body = bytearray()
    for _ in range(frames):
        body += b"FRAME\n"
        for y in range(height):
            row = bytearray(width)
            for x in range(width):
                v = 95 + int(60 * x / width)
                if (x - cx) ** 2 + (y - cy) ** 2 < radius ** 2:
                    v = 175
                if width * 0.15 < x < width * 0.3 and y > height * 0.7:
                    v = 20
                row[x] = v
            body += row
        body += bytes([128]) * (cw * ch) * 2
    path.write_bytes(header + bytes(body))
    return path


def decode_png(data):
    """Decodes an 8-bit RGB or RGBA, non-interlaced PNG. Returns (width, height, channels, bytes)."""
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    pos = 8
    idat = []
    width = height = colour = None
    while pos < len(data):
        length = struct.unpack(">I", data[pos:pos + 4])[0]
        kind = data[pos + 4:pos + 8]
        body = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if kind == b"IHDR":
            width, height, depth, colour, _comp, _filt, interlace = struct.unpack(">IIBBBBB", body)
            if depth != 8 or interlace != 0:
                raise ValueError("only 8-bit, non-interlaced PNG is supported")
        elif kind == b"IDAT":
            idat.append(body)
        elif kind == b"IEND":
            break
    channels = {2: 3, 6: 4}.get(colour)
    if channels is None:
        raise ValueError(f"unsupported colour type {colour}")
    raw = zlib.decompress(b"".join(idat))
    stride = width * channels
    out = bytearray(height * stride)
    prev = bytearray(stride)
    p = 0
    for y in range(height):
        f = raw[p]
        p += 1
        line = raw[p:p + stride]
        p += stride
        cur = bytearray(stride)
        for i in range(stride):
            a = cur[i - channels] if i >= channels else 0
            b = prev[i]
            c = prev[i - channels] if i >= channels else 0
            x = line[i]
            if f == 0:
                v = x
            elif f == 1:
                v = (x + a) & 255
            elif f == 2:
                v = (x + b) & 255
            elif f == 3:
                v = (x + ((a + b) >> 1)) & 255
            elif f == 4:
                pp = a + b - c
                pa, pb, pc = abs(pp - a), abs(pp - b), abs(pp - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                v = (x + pr) & 255
            else:
                raise ValueError(f"bad filter {f}")
            cur[i] = v
        out[y * stride:(y + 1) * stride] = cur
        prev = cur
    return width, height, channels, bytes(out)


class Picture:
    """A decoded picture with pixel access."""

    def __init__(self, png_bytes):
        self.width, self.height, self.channels, self.data = decode_png(png_bytes)

    def pixel(self, x, y):
        i = (y * self.width + x) * self.channels
        return self.data[i], self.data[i + 1], self.data[i + 2]

    def differs(self, other, x, y, tolerance=3):
        a = self.pixel(x, y)
        b = other.pixel(x, y)
        return max(abs(a[0] - b[0]), abs(a[1] - b[1]), abs(a[2] - b[2])) > tolerance

    def unique_colours(self, step=7):
        seen = set()
        for y in range(0, self.height, step):
            for x in range(0, self.width, step):
                seen.add(self.pixel(x, y))
        return len(seen)

    def non_flat_fraction(self, step=3):
        """Share of sampled pixels that differ noticeably from the top-left pixel."""
        base = self.pixel(0, 0)
        total = same = 0
        for y in range(0, self.height, step):
            for x in range(0, self.width, step):
                total += 1
                p = self.pixel(x, y)
                if max(abs(p[0] - base[0]), abs(p[1] - base[1]), abs(p[2] - base[2])) <= 6:
                    same += 1
        return (total - same) / total if total else 0.0

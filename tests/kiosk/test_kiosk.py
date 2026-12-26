"""Kiosk tests. Linux only: they use bash, systemd-analyze and shellcheck, which CI installs.

Nothing here touches the real /etc, /boot, /opt or the real home folder. Dangerous
install paths are tested with --dry-run only. install.sh is sourced with
WXLL_INSTALL_LIB=1 for the function-level tests.
"""

import getpass
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "linux", reason="kiosk tests run on Linux only; CI runs them")

ROOT = Path(__file__).resolve().parents[2]
START = ROOT / "kiosk" / "start.sh"
INSTALL = ROOT / "kiosk" / "install.sh"
SERVICE = ROOT / "kiosk" / "wxll-hx.service"
BOOT_TEXT = "console=tty1 root=PARTUUID=abc rootwait"


def _run(args, timeout=120, **kwargs):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, **kwargs)


def _free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _tree(root):
    out = {}
    for path in sorted(Path(root).rglob("*")):
        if path.is_file():
            out[str(path.relative_to(root))] = path.read_bytes()
    return out


def _install(destdir, *extra, env_extra=None):
    env = dict(os.environ, DESTDIR=str(destdir), WXLL_BROWSER="bash")
    env.update(env_extra or {})
    return _run(["bash", str(INSTALL), "--user", getpass.getuser(), "--port", "9123", *extra], env=env)


def _uninstall(destdir, *extra):
    env = dict(os.environ, DESTDIR=str(destdir), WXLL_BROWSER="bash")
    return _run(["bash", str(INSTALL), "--user", getpass.getuser(), "--uninstall", *extra], env=env)


def _lib(script, env_extra=None):
    """Run a bash snippet with install.sh loaded as a library."""
    env = dict(os.environ, WXLL_INSTALL_LIB="1")
    env.update(env_extra or {})
    return _run(["bash", "-c", f'source "{INSTALL}"\n{script}'], env=env)


@pytest.fixture
def destdir(tmp_path):
    root = tmp_path / "root"
    (root / "boot" / "firmware").mkdir(parents=True)
    (root / "boot" / "firmware" / "cmdline.txt").write_text(BOOT_TEXT, encoding="utf-8")
    return root


def _cmdline(destdir):
    return destdir / "boot" / "firmware" / "cmdline.txt"


def test_bash_syntax_is_valid():
    for script in (START, INSTALL):
        assert _run(["bash", "-n", str(script)]).returncode == 0


def test_shellcheck_is_clean():
    shellcheck = shutil.which("shellcheck")
    assert shellcheck, "shellcheck must be installed (CI installs it)"
    result = _run([shellcheck, str(START), str(INSTALL)])
    assert result.returncode == 0, result.stdout + result.stderr


def test_rendered_unit_passes_systemd_analyze(destdir, tmp_path):
    systemd_analyze = shutil.which("systemd-analyze")
    assert systemd_analyze, "systemd-analyze must be installed (CI installs it)"
    assert _install(destdir).returncode == 0
    unit = (destdir / "etc" / "systemd" / "system" / "wxll-hx.service").read_text(encoding="utf-8")
    for placeholder in ("@USER@", "@GROUP@", "@UID@", "@DEST@", "@PORT@", "@STATE_DIR@", "@HOME@"):
        assert placeholder not in unit
    # The unit points at /opt/wxll-hx. Verify the copy inside the temporary root instead.
    unit = unit.replace("/opt/wxll-hx", str(destdir / "opt" / "wxll-hx"))
    checked = tmp_path / "wxll-hx.service"
    checked.write_text(unit, encoding="utf-8")
    result = _run([systemd_analyze, "verify", str(checked)])
    assert result.returncode == 0, result.stdout + result.stderr


def test_unit_starts_with_the_desktop_and_keeps_tmp_visible():
    text = SERVICE.read_text(encoding="utf-8")
    assert "After=network.target graphical.target display-manager.service" in text
    assert "WantedBy=graphical.target" in text
    assert "PrivateTmp" not in [line.split("=")[0].strip() for line in text.splitlines()]
    assert "Environment=XDG_RUNTIME_DIR=/run/user/@UID@" in text
    assert not [line for line in text.splitlines() if line.startswith("Environment=DISPLAY=")]


def test_dry_run_changes_nothing_and_is_repeatable(destdir):
    before = _tree(destdir)
    first = _install(destdir, "--dry-run")
    second = _install(destdir, "--dry-run")
    assert first.returncode == 0 and second.returncode == 0
    assert first.stdout == second.stdout
    assert "dry run complete" in first.stdout
    assert _tree(destdir) == before


# ----- refusals -------------------------------------------------------------

@pytest.mark.parametrize(
    "dest",
    ["/", "/opt/../opt/wxll-hx", "/opt/wxll-hx/.."],
)
def test_install_refuses_root_and_dot_dot(destdir, dest):
    result = _install(destdir, "--dry-run", "--dest", dest)
    assert result.returncode != 0


def test_install_refuses_the_source_checkout_and_folders_around_it(tmp_path):
    # Dry run with DESTDIR unset: nothing can change, but the path checks run for real.
    env = dict(os.environ, WXLL_BROWSER="bash")
    env.pop("DESTDIR", None)
    user = getpass.getuser()
    base = ["bash", str(INSTALL), "--user", user, "--dry-run"]
    for dest in [str(ROOT), str(ROOT / "server"), str(ROOT.parent)]:
        result = _run([*base, "--dest", dest], env=env)
        assert result.returncode != 0, dest
        assert "source checkout" in result.stderr or "contains the source" in result.stderr
    link = tmp_path / "link-to-source"
    link.symlink_to(ROOT, target_is_directory=True)
    result = _run([*base, "--dest", str(link)], env=env)
    assert result.returncode != 0
    assert "source checkout" in result.stderr


def test_install_refuses_a_non_empty_folder_without_the_marker(destdir):
    target = destdir / "opt" / "wxll-hx"
    target.mkdir(parents=True)
    (target / "keep.txt").write_text("mine", encoding="utf-8")
    result = _install(destdir)
    assert result.returncode != 0
    assert "no wxll-hx marker" in result.stderr
    assert (target / "keep.txt").read_text(encoding="utf-8") == "mine"
    assert not (target / "server").exists()


def test_uninstall_refuses_a_folder_without_the_marker(destdir):
    target = destdir / "opt" / "wxll-hx"
    (target / "server").mkdir(parents=True)
    (target / "server" / "x.py").write_text("x", encoding="utf-8")
    result = _uninstall(destdir)
    assert result.returncode != 0
    assert (target / "server" / "x.py").exists()


def test_uninstall_keeps_files_it_did_not_install(destdir):
    assert _install(destdir).returncode == 0
    target = destdir / "opt" / "wxll-hx"
    (target / "notes.txt").write_text("keep", encoding="utf-8")
    assert _uninstall(destdir).returncode == 0
    assert not (target / "server").exists()
    assert (target / "notes.txt").read_text(encoding="utf-8") == "keep"


# ----- boot word ------------------------------------------------------------

def test_real_install_writes_policy_unit_and_boot_setting_once(destdir):
    assert _install(destdir).returncode == 0
    policy = (destdir / "etc" / "chromium" / "policies" / "managed" / "wxll-hx-camera.json").read_text(encoding="utf-8")
    assert '"VideoCaptureAllowedUrls": ["http://127.0.0.1:9123"]' in policy
    assert '"AudioCaptureAllowedUrls": ["http://127.0.0.1:9123"]' in policy
    assert "file://" not in policy
    assert _cmdline(destdir).read_text(encoding="utf-8") == BOOT_TEXT + " consoleblank=0"
    backup = destdir / "boot" / "firmware" / "cmdline.txt.wxll-hx.bak"
    assert backup.read_text(encoding="utf-8") == BOOT_TEXT
    assert (destdir / "opt" / "wxll-hx" / "kiosk" / "start.sh").stat().st_mode & 0o111
    assert (destdir / "opt" / "wxll-hx" / "server" / "store.py").is_file()
    assert _install(destdir).returncode == 0
    assert _cmdline(destdir).read_text(encoding="utf-8") == BOOT_TEXT + " consoleblank=0"
    assert backup.read_text(encoding="utf-8") == BOOT_TEXT


def test_uninstall_removes_only_the_word_we_added(destdir):
    assert _install(destdir).returncode == 0
    # The owner changes the boot line after the install.
    _cmdline(destdir).write_text(BOOT_TEXT + " consoleblank=0 quiet splash", encoding="utf-8")
    assert _uninstall(destdir).returncode == 0
    assert _cmdline(destdir).read_text(encoding="utf-8") == BOOT_TEXT + " quiet splash"
    assert (destdir / "boot" / "firmware" / "cmdline.txt.wxll-hx.bak").read_text(encoding="utf-8") == BOOT_TEXT


def test_second_install_keeps_the_record_that_we_added_the_word(destdir):
    assert _install(destdir).returncode == 0
    assert _install(destdir).returncode == 0
    assert _uninstall(destdir).returncode == 0
    assert _cmdline(destdir).read_text(encoding="utf-8") == BOOT_TEXT


def test_word_that_was_there_before_is_not_removed(destdir):
    _cmdline(destdir).write_text(BOOT_TEXT + " consoleblank=0", encoding="utf-8")
    assert _install(destdir).returncode == 0
    assert _uninstall(destdir).returncode == 0
    assert _cmdline(destdir).read_text(encoding="utf-8") == BOOT_TEXT + " consoleblank=0"


# ----- ownership and modes (function level, no real root needed) -----------

def test_missing_parent_folders_are_owned_by_the_user_when_root(tmp_path):
    home = tmp_path / "home" / "u"
    home.mkdir(parents=True)
    state = home / ".local" / "state" / "wxll-hx"
    script = f"""
IS_ROOT=1; USER_NAME=alice; GROUP_NAME=staff
chown() {{ printf '%s\\n' "$*" >> "{tmp_path}/chown.log"; }}
ensure_owned_dir "{state}"
"""
    result = _lib(script)
    assert result.returncode == 0, result.stderr
    assert state.is_dir()
    lines = (tmp_path / "chown.log").read_text(encoding="utf-8").splitlines()
    assert lines == [
        f"alice:staff {home / '.local'}",
        f"alice:staff {home / '.local' / 'state'}",
        f"alice:staff {state}",
    ]


def test_existing_folders_keep_their_owner(tmp_path):
    home = tmp_path / "home" / "u"
    (home / ".local").mkdir(parents=True)
    state = home / ".local" / "state" / "wxll-hx"
    script = f"""
IS_ROOT=1; USER_NAME=alice; GROUP_NAME=staff
chown() {{ printf '%s\\n' "$*" >> "{tmp_path}/chown.log"; }}
ensure_owned_dir "{state}"
"""
    assert _lib(script).returncode == 0
    lines = (tmp_path / "chown.log").read_text(encoding="utf-8").splitlines()
    assert lines == [f"alice:staff {state.parent}", f"alice:staff {state}"]


def test_program_files_are_readable_by_everyone(destdir):
    assert _install(destdir).returncode == 0
    target = destdir / "opt" / "wxll-hx"
    for path in [target / "server" / "store.py", target / "app", target / "kiosk" / "start.sh"]:
        assert path.stat().st_mode & 0o004, path
    text = INSTALL.read_text(encoding="utf-8")
    assert "chown -R" not in text
    assert 'chmod -R a+rX "$INSTALL_DIR"' in text


# ----- launcher -------------------------------------------------------------

def _stand_in_browser(tmp_path):
    """A script that records its arguments, DISPLAY and PID, then sleeps as the browser would."""
    script = tmp_path / "fake-chromium.sh"
    script.write_text(
        '#!/usr/bin/env bash\n'
        'printf "%s\\n" "$@" > "$FAKE_ARGS"\n'
        'printf "%s\\n" "${DISPLAY:-}" > "$FAKE_DISPLAY"\n'
        'echo $$ > "$FAKE_PID"\n'
        'exec sleep 300\n',
        encoding="utf-8",
    )
    script.chmod(0o755)
    return script


def _unix_socket(path):
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.bind(str(path))
    return sock


def _env(tmp_path, port, browser=None, display_socket="X9", wait="120"):
    run_dir = tmp_path / "run"
    run_dir.mkdir(exist_ok=True)
    x11_dir = tmp_path / "x11"
    x11_dir.mkdir(exist_ok=True)
    env = dict(os.environ)
    env.update(
        WXLL_ROOT=str(ROOT),
        WXLL_PORT=str(port),
        WXLL_PYTHON=sys.executable,
        WXLL_STATE_DIR=str(tmp_path / "state"),
        WXLL_BROWSER=str(browser or _stand_in_browser(tmp_path)),
        FAKE_ARGS=str(tmp_path / "args.txt"),
        FAKE_DISPLAY=str(tmp_path / "display.txt"),
        FAKE_PID=str(tmp_path / "browser.pid"),
        WXLL_POLL_LIMIT="120",
        WXLL_DISPLAY_WAIT="5",
        WXLL_X11_SOCKET_DIR=str(x11_dir),
        XDG_RUNTIME_DIR=str(run_dir),
    )
    env.pop("DISPLAY", None)
    env.pop("WAYLAND_DISPLAY", None)
    if display_socket:
        _SOCKETS.append(_unix_socket(x11_dir / display_socket))
    return env


# Sockets stay open for the whole test session so the launcher can see them.
_SOCKETS = []


def _launch(tmp_path, port, env=None):
    env = env or _env(tmp_path, port)
    proc = subprocess.Popen(
        ["bash", str(START)],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        start_new_session=True,
    )
    _wait_for(lambda: (tmp_path / "browser.pid").exists(), proc)
    return proc, int(_read(tmp_path / "browser.pid"))


def _read(path):
    return Path(path).read_text(encoding="utf-8").strip()


def _wait_for(condition, proc=None, timeout=60):
    end = time.time() + timeout
    while time.time() < end:
        if condition():
            return
        if proc is not None and proc.poll() is not None:
            raise AssertionError(f"launcher exited early: {proc.stdout.read()}")
        time.sleep(0.1)
    raise AssertionError("timed out")


def _alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:
        state = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8").split(")")[1].split()[0]
        return state != "Z"
    except OSError:
        return False


def _children(pid):
    result = subprocess.run(["ps", "--ppid", str(pid), "-o", "pid=,args="], capture_output=True, text=True)
    return [line.split(None, 1) for line in result.stdout.splitlines() if line.strip()]


def _server_answers(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=2) as sock:
            sock.sendall(b"GET /healthz HTTP/1.0\r\nHost: 127.0.0.1:%d\r\n\r\n" % port)
            return sock.recv(64).startswith(b"HTTP/")
    except OSError:
        return False


def test_sigterm_stops_launcher_server_and_browser(tmp_path):
    port = _free_port()
    proc, browser_pid = _launch(tmp_path, port)
    try:
        _wait_for(lambda: _server_answers(port), proc)
        proc.send_signal(signal.SIGTERM)
        assert proc.wait(timeout=60) == 0
        _wait_for(lambda: not _alive(browser_pid))
        _wait_for(lambda: not _server_answers(port))
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def test_sigint_also_stops_both(tmp_path):
    port = _free_port()
    proc, browser_pid = _launch(tmp_path, port)
    try:
        _wait_for(lambda: _server_answers(port), proc)
        proc.send_signal(signal.SIGINT)
        assert proc.wait(timeout=60) == 0
        _wait_for(lambda: not _alive(browser_pid))
        _wait_for(lambda: not _server_answers(port))
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def test_browser_arguments_use_the_managed_camera_policy(tmp_path):
    port = _free_port()
    proc, _ = _launch(tmp_path, port)
    try:
        _wait_for(lambda: (tmp_path / "args.txt").exists(), proc)
        args = _read(tmp_path / "args.txt").splitlines()
        assert f"http://127.0.0.1:{port}/" in args
        assert all(not a.startswith("file://") for a in args)
        assert "--use-fake-ui-for-media-stream" not in args
        assert "--kiosk" in args
    finally:
        proc.send_signal(signal.SIGTERM)
        proc.wait(timeout=60)


def test_x11_socket_is_detected_and_used(tmp_path):
    port = _free_port()
    proc, _ = _launch(tmp_path, port, env=_env(tmp_path, port, display_socket="X9"))
    try:
        _wait_for(lambda: (tmp_path / "args.txt").exists(), proc)
        assert "--ozone-platform=x11" in _read(tmp_path / "args.txt").splitlines()
        assert _read(tmp_path / "display.txt") == ":9"
    finally:
        proc.send_signal(signal.SIGTERM)
        proc.wait(timeout=60)


def test_wayland_socket_is_detected_and_used(tmp_path):
    port = _free_port()
    env = _env(tmp_path, port, display_socket=None)
    _SOCKETS.append(_unix_socket(Path(env["XDG_RUNTIME_DIR"]) / "wayland-0"))
    proc, _ = _launch(tmp_path, port, env=env)
    try:
        _wait_for(lambda: (tmp_path / "args.txt").exists(), proc)
        assert "--ozone-platform=wayland" in _read(tmp_path / "args.txt").splitlines()
    finally:
        proc.send_signal(signal.SIGTERM)
        proc.wait(timeout=60)


def test_no_display_socket_is_an_error_that_systemd_can_retry(tmp_path):
    port = _free_port()
    env = _env(tmp_path, port, display_socket=None)
    env["WXLL_DISPLAY_WAIT"] = "2"
    result = _run(["bash", str(START)], env=env, timeout=60)
    assert result.returncode == 1
    assert "no Wayland or X11 socket appeared" in result.stdout
    assert not (tmp_path / "args.txt").exists()
    assert not _server_answers(port)


def test_browser_exit_stops_the_server_and_fails(tmp_path):
    port = _free_port()
    browser = tmp_path / "quitter.sh"
    browser.write_text('#!/usr/bin/env bash\necho $$ > "$FAKE_PID"\nexit 3\n', encoding="utf-8")
    browser.chmod(0o755)
    env = _env(tmp_path, port, browser=browser)
    result = _run(["bash", str(START)], env=env, timeout=120)
    assert result.returncode == 1
    assert "Chromium stopped" in result.stdout
    _wait_for(lambda: not _server_answers(port))


def test_server_death_stops_the_browser_and_fails(tmp_path):
    port = _free_port()
    proc, browser_pid = _launch(tmp_path, port)
    try:
        _wait_for(lambda: _server_answers(port), proc)
        server_pids = [int(pid) for pid, args in _children(proc.pid) if "-m server" in args]
        assert server_pids, "server child not found"
        for pid in server_pids:
            os.kill(pid, signal.SIGKILL)
        assert proc.wait(timeout=60) == 1
        _wait_for(lambda: not _alive(browser_pid))
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def test_missing_browser_is_reported_before_anything_starts(tmp_path):
    port = _free_port()
    env = _env(tmp_path, port, browser="/nonexistent/chromium")
    result = _run(["bash", str(START)], env=env, timeout=60)
    assert result.returncode == 1
    assert "WXLL_BROWSER does not name a program" in result.stdout
    assert not _server_answers(port)

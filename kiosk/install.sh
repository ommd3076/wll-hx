#!/usr/bin/env bash
# wxll.hx kiosk installer for Raspberry Pi OS or Debian with systemd.
#
#   sudo bash kiosk/install.sh [--dry-run] [--port N] [--dest DIR] [--user NAME]
#   sudo bash kiosk/install.sh --uninstall [--dry-run] [--dest DIR]
#
# DESTDIR (environment) is a prefix for every system path, as in make install.
# With DESTDIR set, systemctl is not run and the state folder is not created.
# --dry-run prints what would change and changes nothing.
# Running it twice is safe.
#
# Safety: the install folder must not be "/", must not contain "..", must not be the
# source checkout, must not be inside it and must not contain it. An existing non-empty
# folder is used only if it holds the marker file written by an earlier install.
# Uninstall removes files only from a folder that holds the marker. It removes the
# consoleblank word only when this installer added it, and keeps the backup file.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DESTDIR="${DESTDIR:-}"
DEST="/opt/wxll-hx"
PORT="8137"
USER_NAME=""
DRY_RUN=0
UNINSTALL=0
COPIED_DIRS="server app vendor scripts kiosk"
MARKER_NAME=".wxll-hx-install"
MARKER_WORD="consoleblank=0"

say() {
    printf 'wxll-hx install: %s\n' "$*"
}

die() {
    printf 'wxll-hx install: error: %s\n' "$*" >&2
    exit 1
}

usage() {
    cat <<'USAGE'
Usage: install.sh [--dry-run] [--port N] [--dest DIR] [--user NAME]
       install.sh --uninstall [--dry-run] [--dest DIR]
USAGE
}

parse_args() {
    while [ "$#" -gt 0 ]; do
        case "$1" in
            --dry-run) DRY_RUN=1 ;;
            --uninstall) UNINSTALL=1 ;;
            --port)
                [ "$#" -ge 2 ] || die "--port needs a number"
                PORT="$2"
                shift
                ;;
            --dest)
                [ "$#" -ge 2 ] || die "--dest needs a path"
                DEST="$2"
                shift
                ;;
            --user)
                [ "$#" -ge 2 ] || die "--user needs a name"
                USER_NAME="$2"
                shift
                ;;
            -h|--help) usage; exit 0 ;;
            *) usage >&2; die "unknown option: $1" ;;
        esac
        shift
    done
}

validate_inputs() {
    case "$PORT" in
        ''|*[!0-9]*) die "--port must be a number from 1 to 65535" ;;
    esac
    if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
        die "--port must be a number from 1 to 65535"
    fi
    case "$DEST" in
        /*) ;;
        *) die "--dest must be an absolute path" ;;
    esac
    case "$DEST" in
        *[!A-Za-z0-9_./-]*) die "--dest may use only letters, digits, dot, dash, underscore and slash" ;;
    esac
    case "$DEST/" in
        */../*|*/..*/) die "--dest may not contain .." ;;
    esac
    case "$DESTDIR" in
        *..*) die "DESTDIR may not contain .." ;;
    esac
    if [ "$DEST" = "/" ]; then
        die "--dest may not be /"
    fi
}

setup_user() {
    if [ -z "$USER_NAME" ]; then
        USER_NAME="${SUDO_USER:-$(id -un)}"
    fi
    case "$USER_NAME" in
        ''|*[!a-z0-9_-]*) die "the user name may use only lower case letters, digits, dash and underscore" ;;
    esac
    id "$USER_NAME" >/dev/null 2>&1 || die "no such user: $USER_NAME"
    GROUP_NAME="$USER_NAME"
    if group_found="$(id -gn "$USER_NAME" 2>/dev/null)"; then
        GROUP_NAME="$group_found"
    fi
    USER_UID="$(id -u "$USER_NAME")"
    USER_HOME="$( (getent passwd "$USER_NAME" 2>/dev/null | cut -d: -f6) || true)"
    [ -n "$USER_HOME" ] || USER_HOME="/home/$USER_NAME"
    STATE_DIR="$USER_HOME/.local/state/wxll-hx"
}

setup_paths() {
    INSTALL_DIR="$DESTDIR$DEST"
    UNIT="$DESTDIR/etc/systemd/system/wxll-hx.service"
    POLICY="$DESTDIR/etc/chromium/policies/managed/wxll-hx-camera.json"
    MARKER="$INSTALL_DIR/$MARKER_NAME"
    REAL=0
    if [ -z "$DESTDIR" ] && [ "$DRY_RUN" = 0 ]; then
        REAL=1
    fi
    IS_ROOT=0
    if [ "$(id -u)" = 0 ]; then
        IS_ROOT=1
    fi
    if [ "$REAL" = 1 ] && [ "$IS_ROOT" = 0 ]; then
        die "run as root (for example with sudo), or use --dry-run"
    fi
}

physical_path() {
    # Resolves symlinks, "." and ".." for a path that may not exist yet.
    if realpath -m -- "$1" >/dev/null 2>&1; then
        realpath -m -- "$1"
    else
        python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$1"
    fi
}

check_install_path() {
    # Refuses dangerous folders before anything is changed. Used by install and uninstall.
    local target source
    target="$(physical_path "$INSTALL_DIR")"
    source="$(physical_path "$SRC_ROOT")"
    if [ "$target" = "/" ]; then
        die "the install folder resolves to /; refusing"
    fi
    case "$target/" in
        *..*) die "the install folder contains .. ; refusing" ;;
    esac
    case "$target/" in
        "$source/"*) die "the install folder $target is the source checkout or inside it; refusing" ;;
    esac
    case "$source/" in
        "$target/"*) die "the install folder $target contains the source checkout; refusing" ;;
    esac
}

check_install_folder() {
    # An existing folder with content is used only when it holds our marker.
    if [ -e "$INSTALL_DIR" ] && [ ! -d "$INSTALL_DIR" ]; then
        die "$INSTALL_DIR exists and is not a folder; refusing"
    fi
    if [ -d "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ] && [ ! -f "$MARKER" ]; then
        die "$INSTALL_DIR is not empty and has no wxll-hx marker; refusing"
    fi
}

marker_value() {
    # usage: marker_value KEY DEFAULT
    local key="$1" default="$2" line
    if [ -f "$MARKER" ]; then
        line="$(grep "^$key=" "$MARKER" | tail -n 1 || true)"
        if [ -n "$line" ]; then
            printf '%s\n' "${line#*=}"
            return 0
        fi
    fi
    printf '%s\n' "$default"
}

write_file() {
    # usage: write_file PATH MODE CONTENT
    local path="$1" mode="$2" content="$3" tmp
    if [ "$DRY_RUN" = 1 ]; then
        say "would write $path"
        return 0
    fi
    mkdir -p "$(dirname "$path")"
    tmp="$path.tmp.$$"
    printf '%s\n' "$content" > "$tmp"
    chmod "$mode" "$tmp"
    mv -f "$tmp" "$path"
}

write_marker() {
    # usage: write_marker BOOT_ADDED
    write_file "$MARKER" 0644 "wxll-hx install marker
boot_added=$1
port=$PORT
user=$USER_NAME"
}

ensure_owned_dir() {
    # usage: ensure_owned_dir PATH. Creates missing parents and gives the ones it created to the user.
    local path="$1" cur missing=() d
    cur="$path"
    while [ ! -e "$cur" ] && [ "$cur" != "/" ]; do
        missing=("$cur" ${missing[@]+"${missing[@]}"})
        cur="$(dirname "$cur")"
    done
    mkdir -p "$path"
    if [ "$IS_ROOT" = 1 ]; then
        for d in ${missing[@]+"${missing[@]}"}; do
            chown "$USER_NAME:$GROUP_NAME" "$d"
        done
    fi
}

boot_cmdline() {
    local candidate
    for candidate in "$DESTDIR/boot/firmware/cmdline.txt" "$DESTDIR/boot/cmdline.txt"; do
        if [ -f "$candidate" ]; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    return 1
}

remove_word() {
    # usage: remove_word TEXT WORD. Removes the last whole word equal to WORD and prints the rest.
    local text="$1" word="$2" i idx=-1
    local -a words=()
    read -r -a words <<< "$text"
    for i in "${!words[@]}"; do
        if [ "${words[$i]}" = "$word" ]; then
            idx=$i
        fi
    done
    if [ "$idx" -lt 0 ]; then
        printf '%s\n' "$text"
        return 0
    fi
    unset "words[$idx]"
    printf '%s\n' "${words[*]}"
}

write_boot_file() {
    # usage: write_boot_file PATH TEXT. Writes through a temporary file, then syncs.
    local path="$1" text="$2" tmp had_newline=0
    tmp="$path.wxll-tmp.$$"
    if [ "$(tail -c 1 "$path" | od -An -c | tr -d ' ')" = '\n' ]; then
        had_newline=1
    fi
    if [ "$had_newline" = 1 ]; then
        printf '%s\n' "$text" > "$tmp"
    else
        printf '%s' "$text" > "$tmp"
    fi
    sync
    mv -f "$tmp" "$path"
    sync
}

uninstall() {
    local boot_added cmdline text new
    if [ -d "$INSTALL_DIR" ]; then
        if [ ! -f "$MARKER" ]; then
            die "$INSTALL_DIR has no wxll-hx marker; refusing to remove files there"
        fi
    fi
    check_install_path
    boot_added="$(marker_value boot_added 0)"
    say "uninstalling (the state folder $STATE_DIR is kept)"
    if [ "$REAL" = 1 ] && command -v systemctl >/dev/null 2>&1; then
        do_or_say "disable and stop wxll-hx.service" systemctl disable --now wxll-hx.service || true
    fi
    do_or_say "remove $UNIT" rm -f "$UNIT"
    do_or_say "remove $POLICY" rm -f "$POLICY"
    if [ -f "$MARKER" ]; then
        local dir
        for dir in $COPIED_DIRS; do
            do_or_say "remove $INSTALL_DIR/$dir" rm -rf "$INSTALL_DIR/$dir"
        done
        do_or_say "remove the marker $MARKER" rm -f "$MARKER"
        if [ "$DRY_RUN" = 0 ]; then
            rmdir "$INSTALL_DIR" 2>/dev/null || true
        fi
    fi
    if [ "$boot_added" = 1 ] && cmdline="$(boot_cmdline)"; then
        text="$(tr -d '\n' < "$cmdline")"
        new="$(remove_word "$text" "$MARKER_WORD")"
        if [ "$new" = "$text" ]; then
            say "$cmdline does not contain $MARKER_WORD any more; left unchanged"
        elif [ "$DRY_RUN" = 1 ]; then
            say "would remove $MARKER_WORD from $cmdline (the backup is kept)"
        else
            write_boot_file "$cmdline" "$new"
            say "removed $MARKER_WORD from $cmdline (the backup is kept)"
        fi
    fi
    if [ "$REAL" = 1 ] && command -v systemctl >/dev/null 2>&1; then
        do_or_say "reload systemd" systemctl daemon-reload
    fi
    say "uninstall complete"
}

do_or_say() {
    # usage: do_or_say "description" command args...
    local text="$1"
    shift
    if [ "$DRY_RUN" = 1 ]; then
        say "would $text"
        return 0
    fi
    "$@"
}

install_files() {
    local dir
    do_or_say "create $INSTALL_DIR" mkdir -p "$INSTALL_DIR"
    if [ "$DRY_RUN" = 0 ]; then
        write_marker "$(marker_value boot_added 0)"
    else
        say "would write the marker $MARKER"
    fi
    for dir in $COPIED_DIRS; do
        do_or_say "copy $dir to $INSTALL_DIR/$dir" rm -rf "$INSTALL_DIR/$dir"
        if [ "$DRY_RUN" = 0 ]; then
            cp -R "$SRC_ROOT/$dir" "$INSTALL_DIR/$dir"
            find "$INSTALL_DIR/$dir" -name __pycache__ -type d -prune -exec rm -rf {} +
        fi
    done
    do_or_say "copy kiosk/start.sh to $INSTALL_DIR/kiosk" mkdir -p "$INSTALL_DIR/kiosk"
    if [ "$DRY_RUN" = 0 ]; then
        cp "$SRC_ROOT/kiosk/start.sh" "$INSTALL_DIR/kiosk/start.sh"
        chmod 0755 "$INSTALL_DIR/kiosk/start.sh"
        # Program files stay owned by root and are readable by everyone.
        chmod -R a+rX "$INSTALL_DIR"
    fi
}

check_prerequisites() {
    command -v python3 >/dev/null 2>&1 || die "python3 is needed"
    python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' \
        || die "python3 3.11 or newer is needed"
    local browser=""
    if [ -n "${WXLL_BROWSER:-}" ]; then
        command -v "$WXLL_BROWSER" >/dev/null 2>&1 && browser="$WXLL_BROWSER"
    else
        for candidate in chromium chromium-browser; do
            if command -v "$candidate" >/dev/null 2>&1; then
                browser="$candidate"
                break
            fi
        done
    fi
    if [ -z "$browser" ]; then
        if [ "$DRY_RUN" = 1 ]; then
            say "warning: no Chromium found (the real install needs one: sudo apt install chromium)"
        else
            die "no Chromium found; install it with: sudo apt install chromium"
        fi
    fi
    if ! python3 "$SRC_ROOT/scripts/fetch_vendor.py" --check >/dev/null 2>&1; then
        if [ "$DRY_RUN" = 1 ]; then
            say "warning: vendor files are not complete; run scripts/fetch_vendor.py before a real install"
        else
            die "vendor files are not complete; run: python3 scripts/fetch_vendor.py"
        fi
    fi
}

install_policy() {
    local origin="http://127.0.0.1:$PORT"
    write_file "$POLICY" 0644 "{
  \"VideoCaptureAllowedUrls\": [\"$origin\"],
  \"AudioCaptureAllowedUrls\": [\"$origin\"]
}"
}

install_unit() {
    local template="$SRC_ROOT/kiosk/wxll-hx.service" rendered
    rendered="$(sed \
        -e "s|@USER@|$USER_NAME|g" \
        -e "s|@GROUP@|$GROUP_NAME|g" \
        -e "s|@UID@|$USER_UID|g" \
        -e "s|@DEST@|$DEST|g" \
        -e "s|@PORT@|$PORT|g" \
        -e "s|@STATE_DIR@|$STATE_DIR|g" \
        -e "s|@HOME@|$USER_HOME|g" \
        "$template")"
    write_file "$UNIT" 0644 "$rendered"
}

enable_service() {
    if [ -n "$DESTDIR" ]; then
        say "skipped systemctl because DESTDIR is set"
        return 0
    fi
    if [ "$DRY_RUN" = 1 ]; then
        say "would run systemctl daemon-reload and systemctl enable wxll-hx.service"
        return 0
    fi
    command -v systemctl >/dev/null 2>&1 || die "systemctl is needed"
    systemctl daemon-reload
    systemctl enable wxll-hx.service
}

state_folder() {
    if [ -n "$DESTDIR" ]; then
        say "state folder not created because DESTDIR is set ($STATE_DIR)"
        return 0
    fi
    if [ "$DRY_RUN" = 1 ]; then
        say "would create the state folder $STATE_DIR"
        return 0
    fi
    ensure_owned_dir "$STATE_DIR"
}

boot_setting() {
    # Sets BOOT_ADDED to 1 only when this run appended the word. An earlier 1 is kept.
    local cmdline text lines
    BOOT_ADDED="$(marker_value boot_added 0)"
    if ! cmdline="$(boot_cmdline)"; then
        say "no boot command line file found; boot setting skipped"
        return 0
    fi
    text="$(tr -d '\n' < "$cmdline")"
    lines="$(wc -l < "$cmdline" | tr -d ' ')"
    if [[ " $text " == *" $MARKER_WORD "* ]]; then
        say "boot setting $MARKER_WORD already present in $cmdline"
        return 0
    fi
    [ "$lines" -le 1 ] || die "$cmdline has more than one line; not changed"
    if [ "$DRY_RUN" = 1 ]; then
        say "would back up $cmdline and append $MARKER_WORD"
        return 0
    fi
    if [ ! -f "$cmdline.wxll-hx.bak" ]; then
        cp -p "$cmdline" "$cmdline.wxll-hx.bak"
    fi
    write_boot_file "$cmdline" "$text $MARKER_WORD"
    BOOT_ADDED=1
    say "appended $MARKER_WORD to $cmdline (backup at $cmdline.wxll-hx.bak)"
}

install_main() {
    say "installing to $INSTALL_DIR for user $USER_NAME on port $PORT"
    check_install_path
    check_install_folder
    check_prerequisites
    install_files
    state_folder
    install_policy
    install_unit
    enable_service
    boot_setting
    if [ "$DRY_RUN" = 0 ]; then
        write_marker "$BOOT_ADDED"
    fi
    if [ "$DRY_RUN" = 1 ]; then
        say "dry run complete; nothing was changed"
    else
        say "install complete: sudo systemctl start wxll-hx (reboot to apply the boot setting)"
    fi
}

main() {
    parse_args "$@"
    validate_inputs
    setup_user
    setup_paths
    if [ "$UNINSTALL" = 1 ]; then
        uninstall
    else
        install_main
    fi
}

# Tests source this file with WXLL_INSTALL_LIB=1 to call the functions without running main.
if [ "${WXLL_INSTALL_LIB:-0}" != 1 ]; then
    main "$@"
fi

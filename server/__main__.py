"""Run with: python -m server [--port N] [--state-dir D]

Prints "listening on http://127.0.0.1:<port>" once the socket is bound, then serves
until SIGTERM, SIGINT (Ctrl+C) or SIGBREAK (Windows Ctrl+Break) asks it to stop.
"""

import argparse
import os
import signal
import sys
import threading

from .app import make_server
from .store import NewerDatabase, default_state_dir


def _parse(argv):
    parser = argparse.ArgumentParser(prog="python -m server")
    parser.add_argument("--port", type=int, default=8137, help="port on 127.0.0.1; 0 picks a free port")
    parser.add_argument("--state-dir", default=None, help="folder for the database (default WXLL_STATE_DIR)")
    args = parser.parse_args(argv)
    if not 0 <= args.port <= 65535:
        parser.error("port must be between 0 and 65535")
    return args


def main(argv=None):
    args = _parse(sys.argv[1:] if argv is None else argv)
    state_dir = args.state_dir or os.environ.get("WXLL_STATE_DIR") or str(default_state_dir())
    try:
        httpd = make_server(args.port, state_dir)
    except NewerDatabase as exc:
        print(f"error: {exc}", file=sys.stderr, flush=True)
        return 2
    except OSError as exc:
        print(f"error: cannot start the server: {exc}", file=sys.stderr, flush=True)
        return 1

    def stop(signum, frame):
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, stop)

    port = httpd.server_address[1]
    print(f"listening on http://127.0.0.1:{port}", flush=True)
    try:
        httpd.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    print("stopped", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())

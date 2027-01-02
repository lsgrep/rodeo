#!/usr/bin/env python3
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time

def signal_tree(pid: int, sig: int):
    try:
        os.killpg(pid, sig)
    except Exception:
        try:
            os.kill(pid, sig)
        except Exception:
            pass

def set_winsize(fd: int, rows: int, cols: int):
    try:
        winsize = struct.pack("HHHH", max(1, rows), max(1, cols), 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except Exception:
        pass

def main():
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: pty_bridge.py <cmd> [args...]\n")
        sys.exit(1)

    cols = int(os.environ.get("RODEO_COLS", "110"))
    rows = int(os.environ.get("RODEO_ROWS", "32"))
    cmd = sys.argv[1:]

    pid, master_fd = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm-256color"
        os.environ["COLORTERM"] = "truecolor"
        try:
            os.execvp(cmd[0], cmd)
        except Exception as e:
            sys.stderr.write(f"Failed to exec {cmd[0]}: {e}\r\n")
            os._exit(127)

    set_winsize(master_fd, rows, cols)
    stdin_fd = sys.stdin.fileno()
    stdout_fd = sys.stdout.fileno()
    in_buf = b""

    def _on_sigterm(_signum, _frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, _on_sigterm)

    try:
        while True:
            rlist, _, _ = select.select([master_fd, stdin_fd], [], [], 0.5)
            if master_fd in rlist:
                try:
                    data = os.read(master_fd, 16384)
                except OSError:
                    break
                if not data:
                    break
                os.write(stdout_fd, data)

            if stdin_fd in rlist:
                chunk = os.read(stdin_fd, 16384)
                if not chunk:
                    break
                in_buf += chunk
                while b"\n" in in_buf:
                    line, in_buf = in_buf.split(b"\n", 1)
                    if not line:
                        continue
                    try:
                        msg = json.loads(line.decode("utf-8"))
                        mtype = msg.get("type")
                        if mtype == "input":
                            raw = msg.get("data", "").encode("utf-8")
                            if raw:
                                os.write(master_fd, raw)
                        elif mtype == "resize":
                            c = int(msg.get("cols", 110))
                            r = int(msg.get("rows", 32))
                            set_winsize(master_fd, r, c)
                            signal_tree(pid, signal.SIGWINCH)
                    except Exception:
                        pass
    finally:
        try:
            os.close(master_fd)
        except Exception:
            pass
        try:
            waited_pid, _ = os.waitpid(pid, os.WNOHANG)
            if waited_pid == 0:
                signal_tree(pid, signal.SIGTERM)
                for _ in range(20):
                    time.sleep(0.05)
                    waited_pid, _ = os.waitpid(pid, os.WNOHANG)
                    if waited_pid != 0:
                        break
                if waited_pid == 0:
                    signal_tree(pid, signal.SIGKILL)
                    os.waitpid(pid, os.WNOHANG)
        except Exception:
            pass

if __name__ == "__main__":
    main()

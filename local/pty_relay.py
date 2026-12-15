# PTY relay for the DevSpace local service, using only Python's standard library (no native npm module).
# Usage: python3 -I pty_relay.py COLS ROWS PROGRAM [ARGS...]
# (Not named pty.py: Python would import this file instead of the standard pty module.)
# stdin -> terminal input, terminal output -> stdout, fd 3 takes "COLS ROWS\n" resize lines.
# Exits with the program's exit code (128 + signal number if it was killed).
import fcntl, os, pty, select, signal, struct, sys, termios

def main():
    cols, rows = int(sys.argv[1]), int(sys.argv[2])
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.execvp(sys.argv[3], sys.argv[3:])
        finally:
            os._exit(127)

    def resize(c, r):
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))

    resize(cols, rows)

    # The program runs in its own session; pass termination on to its process group.
    def forward(signum, _frame):
        try:
            os.killpg(os.getpgid(pid), signum)
        except OSError:
            pass
    for s in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        signal.signal(s, forward)

    watched = [fd, 0]
    try:
        os.fstat(3)
        watched.append(3)
    except OSError:
        pass
    pending = b""
    while True:
        try:
            ready, _, _ = select.select(watched, [], [])
        except InterruptedError:
            continue
        if fd in ready:
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b""
            if not data:
                break
            os.write(1, data)
        if 0 in ready:
            data = os.read(0, 65536)
            if data:
                os.write(fd, data)
            else:
                watched.remove(0)
        if 3 in ready:
            data = os.read(3, 1024)
            if not data:
                watched.remove(3)
            else:
                pending += data
                while b"\n" in pending:
                    line, pending = pending.split(b"\n", 1)
                    try:
                        c, r = (int(x) for x in line.split())
                        resize(c, r)
                        os.kill(pid, signal.SIGWINCH)
                    except (ValueError, OSError):
                        pass
    _, status = os.waitpid(pid, 0)
    if os.WIFEXITED(status):
        sys.exit(os.WEXITSTATUS(status))
    sys.exit(128 + os.WTERMSIG(status))

if __name__ == "__main__":
    try:
        main()
    except OSError as e:
        sys.stderr.write("devspace-pty: %s\n" % e)
        sys.exit(90)

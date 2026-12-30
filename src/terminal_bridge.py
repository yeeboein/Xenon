#!/usr/bin/env python3
"""Run a command on a pseudo-terminal, relaying stdio. fd 3 receives "rows cols" resizes."""
import fcntl, os, pty, select, signal, struct, sys, termios

pid, fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    os.execvp(sys.argv[1], sys.argv[1:])


def resize(rows, cols):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def stop(*_):
    os.kill(pid, signal.SIGHUP)
    sys.exit(0)


signal.signal(signal.SIGTERM, stop)
resize(24, 80)
watch = [fd, 0, 3]
while True:
    ready, _, _ = select.select(watch, [], [])
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        while data:
            data = data[os.write(1, data):]
    if 0 in ready:
        data = os.read(0, 65536)
        if not data:
            stop()
        while data:
            data = data[os.write(fd, data):]
    if 3 in ready:
        data = os.read(3, 256)
        if not data:
            watch.remove(3)
            continue
        try:
            rows, cols = map(int, data.decode().split("\n")[-2].split())
            resize(rows, cols)
        except (ValueError, IndexError):
            pass
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))

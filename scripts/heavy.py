#!/usr/bin/env python3
"""python3 scripts/heavy.py <command...>: runs one heavy command at a time on this machine, across all agents.
Waits for its turn; the system frees the turn when the command ends or is killed.
Works on macOS, Linux and Windows (on Windows run it as `python scripts/heavy.py ...`)."""
import os
import shutil
import subprocess
import sys
import tempfile
import time

LOCK_PATH = os.path.join(tempfile.gettempdir(), "pns-heavy.lock")


def take_turn(turn):
    if os.name == "nt":
        import msvcrt

        while True:
            try:
                turn.seek(0)
                msvcrt.locking(turn.fileno(), msvcrt.LK_NBLCK, 1)
                return
            except OSError:
                time.sleep(1)
    else:
        import fcntl

        fcntl.flock(turn, fcntl.LOCK_EX)


def resolve(command):
    # Windows does not find `pnpm` or `npx` (.cmd shims) without the full path.
    found = shutil.which(command[0])
    return [found, *command[1:]] if found else command


if len(sys.argv) < 2:
    sys.exit("usage: heavy.py <command...>")

with open(LOCK_PATH, "a+") as turn:
    take_turn(turn)
    sys.exit(subprocess.call(resolve(sys.argv[1:])))

#!/usr/bin/env python3
"""python3 scripts/heavy.py <command...>: runs one heavy command at a time on this machine, across all agents.
Waits for its turn; the system frees the turn when the command ends or is killed."""
import fcntl
import subprocess
import sys

with open("/tmp/pns-heavy.lock", "w") as turn:
    fcntl.flock(turn, fcntl.LOCK_EX)
    sys.exit(subprocess.call(sys.argv[1:]))

"""Spacing of the requests to a site that asks for a `Crawl-delay`.

Every CLI call is its own process, so the time of the last request to a host is
kept in a file, and the lock on that file gives out one turn at a time to all the
processes of this machine. Uses `fcntl`: Linux and macOS.
"""

import fcntl
import os
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Iterator, TextIO

# In the home of the user: the code directory may be read-only (the Docker image),
# and a fixed path in the shared temp directory could be taken by another user
STATE_DIR = Path.home() / ".cache" / "cars-webscrapper" / "pacing"


def _open_record(path: Path) -> TextIO:
    """For reading and overwriting, created empty if missing, never truncated on open."""
    return open(path, "r+", opener=lambda name, flags: os.open(name, flags | os.O_CREAT, 0o644))


def _remaining(record: TextIO, delay: float, now: float) -> float:
    """Seconds still to wait. The whole delay when the record does not say when
    the last request was, and never more (the clock may have been set back)."""
    record.seek(0)
    try:
        last = float(record.read())
    except ValueError:
        return delay
    return min(max(last + delay - now, 0.0), delay)


def _stamp(record: TextIO, now: float) -> None:
    record.seek(0)
    record.write(str(now))
    record.truncate()
    record.flush()


@contextmanager
def request_turn(
    hostname: str,
    delay: float,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.time,
) -> Iterator[None]:
    """The turn to send one request to `hostname`, made inside the block. The
    block starts at least `delay` seconds after the previous one for the host
    ended, in this process or another."""
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    with _open_record(STATE_DIR / hostname) as record:
        # Released when the file is closed, also if the process is killed
        fcntl.flock(record, fcntl.LOCK_EX)
        sleep(_remaining(record, delay, clock()))
        # Stamped before too: a process killed during its request leaves a record
        _stamp(record, clock())
        try:
            yield
        finally:
            _stamp(record, clock())

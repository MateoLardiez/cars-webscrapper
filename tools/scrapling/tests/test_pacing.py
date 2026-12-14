import fcntl
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from cars_extractors.pacing import request_turn

HOST = "example.com"
DELAY = 1.0
TOOL_DIR = Path(__file__).resolve().parent.parent


class FakeTime:
    """A clock that only moves when something sleeps."""

    def __init__(self) -> None:
        self.now = 1000.0
        self.waits: list[float] = []

    def clock(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.waits.append(seconds)
        self.now += seconds


def turn(time: FakeTime, host: str = HOST):
    return request_turn(host, DELAY, sleep=time.sleep, clock=time.clock)


def test_without_a_previous_request_it_waits_the_whole_delay():
    time = FakeTime()
    with turn(time):
        pass
    assert time.waits == [DELAY]


def test_it_waits_what_is_left_since_the_previous_request_ended():
    time = FakeTime()
    with turn(time):
        time.now += 5  # a slow answer: the delay counts from its end
    time.now += 0.25
    with turn(time):
        pass
    assert time.waits == [DELAY, 0.75]


def test_it_does_not_wait_when_the_delay_already_passed():
    time = FakeTime()
    with turn(time):
        pass
    time.now += DELAY * 3
    with turn(time):
        pass
    assert time.waits == [DELAY, 0.0]


def test_a_failed_request_counts():
    time = FakeTime()
    with pytest.raises(ConnectionError):
        with turn(time):
            time.now += 5
            raise ConnectionError("reset")
    with turn(time):
        pass
    assert time.waits == [DELAY, DELAY]


def test_each_host_has_its_own_turn():
    time = FakeTime()
    with turn(time):
        with turn(time, "other.example.com"):  # would block forever on a shared lock
            pass


@pytest.mark.parametrize("record", ["", "garbage", "99999999999"])
def test_a_wrong_record_never_makes_it_wait_more_than_the_delay(pacing_state, record):
    pacing_state.mkdir()
    (pacing_state / HOST).write_text(record)
    time = FakeTime()
    with turn(time):
        pass
    assert time.waits == [DELAY]


_ONE_TURN = """
from cars_extractors.pacing import request_turn

with request_turn("example.com", 0):
    pass
"""


def test_it_works_when_the_code_directory_is_read_only(tmp_path):
    """As in the Docker image: the code belongs to root and another user runs it."""
    install, home = tmp_path / "install", tmp_path / "home"
    package = install / "cars_extractors"
    shutil.copytree(TOOL_DIR / "cars_extractors", package, ignore=shutil.ignore_patterns("__pycache__"))
    home.mkdir()
    package.chmod(0o555)
    install.chmod(0o555)
    try:
        run = subprocess.run(
            [sys.executable, "-B", "-c", _ONE_TURN],
            cwd=install, env={**os.environ, "HOME": str(home), "PYTHONPATH": str(install)},
            capture_output=True, text=True, timeout=30,
        )
    finally:
        install.chmod(0o755)
        package.chmod(0o755)
    assert run.returncode == 0, run.stderr
    assert list(home.rglob("example.com"))


# One search: its own process, asking the same Asofix site twice. The request is
# faked, and prints when it started and ended
_SEARCH = """
import sys, time
from pathlib import Path
from cars_extractors import asofix, pacing

pacing.STATE_DIR = Path(sys.argv[1])
asofix.CRAWL_DELAY_SECONDS = float(sys.argv[2])

def send(url):
    start = time.time()
    time.sleep(0.05)
    print(start, time.time(), flush=True)
    return 200, b"{}"

print("ready", flush=True)
for _ in range(2):
    asofix._get("https://grupoquijada.com.ar/api/catalog", send=send)
"""


def test_simultaneous_searches_never_request_a_site_closer_than_its_delay(pacing_state):
    delay = 0.3
    pacing_state.mkdir()
    # Holding the turn until both searches are up makes them compete for it
    with open(pacing_state / "grupoquijada.com.ar", "w") as record:
        fcntl.flock(record, fcntl.LOCK_EX)
        searches = [
            subprocess.Popen(
                [sys.executable, "-c", _SEARCH, str(pacing_state), str(delay)],
                cwd=TOOL_DIR, stdout=subprocess.PIPE, text=True,
            )
            for _ in range(2)
        ]
        for search in searches:
            assert search.stdout.readline() == "ready\n"

    requests: list[tuple[float, float]] = []
    for search in searches:
        output, _ = search.communicate(timeout=30)
        assert search.returncode == 0
        requests += [tuple(map(float, line.split())) for line in output.splitlines()]

    requests.sort()
    assert len(requests) == 4
    gaps = [start - end for (_, end), (start, _) in zip(requests, requests[1:])]
    assert min(gaps) >= delay - 0.01

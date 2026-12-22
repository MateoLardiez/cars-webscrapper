"""The one place the adapters make HTTP requests, with one timeout and retry policy.

A request waits TIMEOUT_SECONDS at most and is made once by `fetch` and `post`:
`send_with_retry` adds the only retry, so a URL costs two attempts at most.

Requests of a process share a connection per host through a `FetcherSession`
(a curl_cffi session). Its curl handles are not thread-safe and the details of
a batch run in several threads, so every thread gets its own session.
"""

import atexit
import threading
import time
from typing import Any, Callable, TypeVar

from scrapling.fetchers import FetcherSession

TIMEOUT_SECONDS = 15
RETRY_DELAY_SECONDS = 2.0
# For `StealthyFetcher.fetch`. The timeout (ms) is of each wait on the page, not of
# the whole load, and `retries` counts attempts (Scrapling's defaults: 30 s and 3)
BROWSER_LIMITS = {"timeout": 20_000, "retries": 1}

Body = TypeVar("Body")

_local = threading.local()
_sessions: list[Any] = []
_sessions_lock = threading.Lock()


def _session() -> Any:
    session = getattr(_local, "session", None)
    if session is None:
        # The site may reject the TLS handshake of a client that does not look like a browser.
        # Scrapling's `retries` counts attempts (3 by default): one, the retry is ours
        manager = FetcherSession(
            impersonate="chrome", stealthy_headers=True, timeout=TIMEOUT_SECONDS, retries=1
        )
        session = manager.__enter__()
        _local.session = session
        with _sessions_lock:
            _sessions.append(manager)
    return session


def _close_sessions() -> None:
    with _sessions_lock:
        managers = list(_sessions)
        _sessions.clear()
    for manager in managers:
        try:
            manager.__exit__(None, None, None)
        except Exception:
            pass


atexit.register(_close_sessions)


def fetch(url: str, **options: Any) -> Any:
    """GET `url` once and return the response whatever its status."""
    return _session().get(url, **options)


def post(url: str, **options: Any) -> Any:
    """POST `url` once and return the response whatever its status."""
    return _session().post(url, **options)


def send_with_retry(
    send: Callable[[], tuple[int, Body]], sleep: Callable[[float], None] = time.sleep
) -> tuple[int, Body]:
    """The (status, body) of `send`, which makes one request. A network error,
    429 or 5xx is retried once, so one blip does not lose a page or a car. A
    second network error raises to the caller."""
    try:
        status, body = send()
    except Exception:
        pass
    else:
        if status != 429 and status < 500:
            return status, body
    sleep(RETRY_DELAY_SECONDS)
    return send()


def read_body(send: Callable[[], tuple[int, Body]], sleep: Callable[[float], None] = time.sleep) -> Body:
    """As `send_with_retry`, but anything but a 200 is a RuntimeError("HTTP <status>")."""
    status, body = send_with_retry(send, sleep)
    if status != 200:
        raise RuntimeError(f"HTTP {status}")
    return body

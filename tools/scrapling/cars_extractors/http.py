"""The one place the adapters make an HTTP GET.

Requests of a process share a connection per host through a `FetcherSession`
(a curl_cffi session). Its curl handles are not thread-safe and the details of
a batch run in several threads, so every thread gets its own session.
"""

import atexit
import threading
from typing import Any

from scrapling.fetchers import FetcherSession

_local = threading.local()
_sessions: list[Any] = []
_sessions_lock = threading.Lock()


def _session() -> Any:
    session = getattr(_local, "session", None)
    if session is None:
        # The site may reject the TLS handshake of a client that does not look like a browser
        manager = FetcherSession(impersonate="chrome", stealthy_headers=True)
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
    """GET `url` and return the response whatever its status."""
    return _session().get(url, **options)


def get(url: str, **options: Any) -> Any:
    """GET `url`; anything but a 200 is a RuntimeError("HTTP <status>")."""
    page = fetch(url, **options)
    if page.status != 200:
        raise RuntimeError(f"HTTP {page.status}")
    return page

"""The one timeout and retry policy of the HTTP requests, and the adapters that use it."""

import socket
import threading
from types import SimpleNamespace

import pytest

from cars_extractors import autopremium, caballito, http, service


def no_sleep(_seconds: float) -> None:
    pass


def answering(*answers):
    """A send that gives each answer in turn. An exception is raised."""
    pending = list(answers)

    def send(*_args):
        answer = pending.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    send.pending = pending
    return send


@pytest.mark.parametrize("failure", [(429, b""), (500, b""), (503, b""), ConnectionError()])
def test_a_transient_failure_is_retried_once_after_a_wait(failure):
    waits: list[float] = []
    assert http.read_body(answering(failure, (200, b"ok")), waits.append) == b"ok"
    assert waits == [http.RETRY_DELAY_SECONDS]


@pytest.mark.parametrize("status", [301, 403, 404])
def test_any_other_status_is_not_retried(status):
    send = answering((status, b""), (200, b"ok"))
    with pytest.raises(RuntimeError, match=f"HTTP {status}"):
        http.read_body(send, no_sleep)
    assert len(send.pending) == 1


def test_a_second_failure_is_the_last_attempt():
    send = answering((503, b""), (502, b""), (200, b"ok"))
    with pytest.raises(RuntimeError, match="HTTP 502"):
        http.read_body(send, no_sleep)
    assert len(send.pending) == 1
    with pytest.raises(TimeoutError):
        http.read_body(answering(ConnectionError(), TimeoutError()), no_sleep)


@pytest.fixture
def silent_server():
    """A server that accepts connections and never answers them."""
    server = socket.create_server(("127.0.0.1", 0))
    connections: list[socket.socket] = []

    def accept() -> None:
        while True:
            try:
                connections.append(server.accept()[0])
            except OSError:
                return

    threading.Thread(target=accept, daemon=True).start()
    yield f"http://127.0.0.1:{server.getsockname()[1]}/", connections
    server.close()
    for connection in connections:
        connection.close()


@pytest.mark.parametrize("method", ["fetch", "post"])
def test_a_url_that_does_not_answer_is_requested_twice(monkeypatch, silent_server, method):
    url, connections = silent_server
    monkeypatch.setattr(http, "TIMEOUT_SECONDS", 1)
    monkeypatch.setattr(http, "_local", threading.local())
    monkeypatch.setattr(http, "_sessions", [])

    def send():
        page = getattr(http, method)(url)
        return page.status, page.body

    with pytest.raises(Exception, match="timed out"):
        http.read_body(send, no_sleep)
    assert len(connections) == 2


def test_the_worst_case_of_a_url_is_under_40_seconds():
    assert 2 * http.TIMEOUT_SECONDS + http.RETRY_DELAY_SECONDS < 40


def test_autopremium_survives_a_503():
    send = answering((503, b""), (200, b"car page"))
    assert autopremium._get("https://autopremium.com.ar/Ficha/MLA1/x", send=send, sleep=no_sleep) == "car page"


def test_caballito_survives_a_503():
    send = answering((503, b""), (200, b"[]"))
    url = "https://www.caballitoautomotores.com/usados/"
    assert caballito.fetch(url, send=send, sleep=no_sleep) == "[]"


def page(status: int, html: str = "") -> SimpleNamespace:
    return SimpleNamespace(status=status, html_content=html)


@pytest.fixture
def browser(monkeypatch):
    """The URLs opened in the stealth browser."""
    opened: list[str] = []

    def open_page(url, **options):
        assert (options["timeout"], options["retries"]) == (20_000, 1)
        opened.append(url)
        return page(200, "from the browser")

    monkeypatch.setattr(service.StealthyFetcher, "fetch", open_page)
    return opened


def fetch_html(monkeypatch, *answers) -> str:
    send = answering(*answers)
    monkeypatch.setattr(service, "http_fetch", send)
    return service._fetch_html("https://a.test/1", sleep=no_sleep)


def test_fetch_html_retries_a_503_before_opening_the_browser(monkeypatch, browser):
    assert fetch_html(monkeypatch, page(503), page(200, "plain")) == "plain"
    assert browser == []


@pytest.mark.parametrize("answers", [[403], [429, 429], [503, 503]])
def test_fetch_html_opens_the_browser_when_blocked(monkeypatch, browser, answers):
    assert fetch_html(monkeypatch, *map(page, answers)) == "from the browser"
    assert browser == ["https://a.test/1"]

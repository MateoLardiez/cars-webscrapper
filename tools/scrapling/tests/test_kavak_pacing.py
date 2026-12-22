"""Kavak's robots.txt asks for `Crawl-delay: 20`: every request the service makes
to it, plain or with the browser, waits its turn. Offline, with a fake clock."""

from functools import partial
from pathlib import Path
from types import SimpleNamespace

import pytest

from cars_extractors import http, kavak, pacing, service

FIXTURES = Path(__file__).parent / "fixtures"
LIST_URL = "https://www.kavak.com/ar/usados"
CARS = [f"https://www.kavak.com/ar/venta/ford-ka?id={n}" for n in (1, 2)]


class FakeSite:
    """A clock that only moves when something sleeps or a request is answered,
    and the start and end of every request."""

    def __init__(self, monkeypatch, statuses=(), browser_status=200):
        self.now = 1000.0
        self.requests: list[tuple[str, float, float]] = []
        self.options: list[dict] = []
        self.statuses = list(statuses)  # of the next plain requests, then 200
        self.browser_status = browser_status
        self.html = (FIXTURES / "kavak_list.html").read_text()
        monkeypatch.setattr(service, "request_turn", partial(pacing.request_turn, sleep=self.sleep, clock=self.clock))
        monkeypatch.setattr(service, "http_fetch", self.get)
        # The wait before a retry passes on the fake clock too
        monkeypatch.setattr(service, "send_with_retry", lambda send, _sleep: http.send_with_retry(send, self.sleep))
        monkeypatch.setattr(service.StealthyFetcher, "fetch", self.browse)

    def clock(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds

    def _answer(self, kind: str, status, options: dict):
        start = self.now
        self.now += 2
        self.requests.append((kind, start, self.now))
        self.options.append(options)
        if isinstance(status, Exception):
            raise status
        return SimpleNamespace(status=status, html_content=self.html)

    def get(self, url: str, **options):
        return self._answer("http", self.statuses.pop(0) if self.statuses else 200, options)

    def browse(self, url: str, **options):
        return self._answer("browser", self.browser_status, options)

    def gaps(self) -> list[float]:
        return [start - end for (_, _, end), (_, start, _) in zip(self.requests, self.requests[1:])]


def test_the_requests_of_a_list_and_its_details_are_a_crawl_delay_apart(monkeypatch):
    site = FakeSite(monkeypatch)

    assert service.list_listings(LIST_URL)["listings"]
    service.get_listing_details(CARS)

    assert len(site.requests) == 3
    assert min(site.gaps()) >= 20


def test_the_browser_fallback_waits_its_turn_too(monkeypatch):
    site = FakeSite(monkeypatch, statuses=[403])

    assert service.list_listings(LIST_URL)["listings"]

    assert [kind for kind, _, _ in site.requests] == ["http", "browser"]
    assert min(site.gaps()) >= 20


def test_the_browser_never_retries_on_its_own(monkeypatch):
    """The plain requests cannot either: the session of `http.py` has retries=1."""
    site = FakeSite(monkeypatch, statuses=[403])

    service.list_listings(LIST_URL)

    assert site.options[-1]["retries"] == 1


def test_a_network_error_is_retried_once_after_the_delay(monkeypatch):
    site = FakeSite(monkeypatch, statuses=[ConnectionError("reset")])

    assert service.list_listings(LIST_URL)["listings"]

    assert len(site.requests) == 2
    assert min(site.gaps()) >= 20


def test_a_second_network_error_is_reported(monkeypatch):
    FakeSite(monkeypatch, statuses=[ConnectionError("reset"), ConnectionError("reset")])

    assert service.list_listings(LIST_URL)["error"] == "ConnectionError: reset"


def test_kavak_tells_the_backend_its_limits():
    kavak_entry = next(site for site in service.list_sites()["sites"] if site["id"] == "kavak")

    assert kavak_entry["max_pages"] == kavak.MAX_PAGES
    assert kavak_entry["details_batch"] == kavak.DETAILS_BATCH
    carone_entry = next(site for site in service.list_sites()["sites"] if site["id"] == "carone")
    assert "max_pages" not in carone_entry

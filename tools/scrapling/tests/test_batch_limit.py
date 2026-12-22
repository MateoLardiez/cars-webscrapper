"""A batch stops starting links before the backend kills the whole process.
Offline, with a fake clock."""

import pytest

from cars_extractors import service

KAVAK_URLS = [f"https://www.kavak.com/ar/venta/car-{n}" for n in range(6)]


class SlowSite:
    """Every request takes `seconds` on a clock that only moves with them."""

    def __init__(self, monkeypatch, seconds: float):
        self.now = 1000.0
        self.seconds = seconds
        self.requested: list[str] = []
        monkeypatch.setattr(service.get_adapter(KAVAK_URLS[0]), "parse_listing_details",
                            lambda _text, url: {"name": "Ka", "link": url})

    def clock(self) -> float:
        return self.now

    def fetch(self, url: str) -> str:
        self.requested.append(url)
        self.now += self.seconds
        return ""

    def read(self, urls: list[str]) -> list[dict]:
        return service.get_listing_details(urls, fetch_html=self.fetch, clock=self.clock)["results"]


def test_no_link_is_started_after_the_time_limit(monkeypatch):
    site = SlowSite(monkeypatch, seconds=30)

    results = site.read(KAVAK_URLS)

    assert site.requested == KAVAK_URLS[:3]  # started at 0, 30 and 60 s
    assert [r["url"] for r in results] == KAVAK_URLS
    assert all("listing" in r for r in results[:3])
    for result in results[3:]:
        assert result == {"url": result["url"], "error": "TimeoutError: Not read, the batch ran out of time"}


@pytest.mark.parametrize("seconds, started", [(service.BATCH_SECONDS - 0.5, 2), (service.BATCH_SECONDS, 1)])
def test_the_limit_is_checked_when_each_link_starts(monkeypatch, seconds, started):
    site = SlowSite(monkeypatch, seconds)

    site.read(KAVAK_URLS[:3])

    assert len(site.requested) == started


def test_the_limit_leaves_room_for_the_links_in_progress():
    """The backend kills the process at 180 s. A link takes at most 32 s of HTTP
    and about 60 s of browser."""
    assert service.BATCH_SECONDS + 32 + 60 < 180

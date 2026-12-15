import threading
from types import SimpleNamespace

import pytest

from cars_extractors import http


class FakeManager:
    created: list["FakeManager"] = []

    def __init__(self, **options):
        self.options = options
        self.requests: list[str] = []
        self.status = 200
        FakeManager.created.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def get(self, url, **options):
        self.requests.append(url)
        return SimpleNamespace(status=self.status, body=b"ok")


@pytest.fixture(autouse=True)
def fake_session(monkeypatch):
    FakeManager.created = []
    monkeypatch.setattr(http, "FetcherSession", FakeManager)
    monkeypatch.setattr(http, "_local", threading.local())
    monkeypatch.setattr(http, "_sessions", [])
    yield


def test_requests_of_a_thread_share_one_chrome_session():
    http.fetch("https://a.test/1")
    http.fetch("https://a.test/2")
    assert len(FakeManager.created) == 1
    assert FakeManager.created[0].options == {"impersonate": "chrome", "stealthy_headers": True}
    assert FakeManager.created[0].requests == ["https://a.test/1", "https://a.test/2"]


def test_each_thread_gets_its_own_session():
    http.fetch("https://a.test/1")
    worker = threading.Thread(target=http.fetch, args=("https://a.test/2",))
    worker.start()
    worker.join()
    assert len(FakeManager.created) == 2


def test_fetch_returns_any_status():
    http.fetch("https://a.test/1")
    FakeManager.created[0].status = 404
    assert http.fetch("https://a.test/2").status == 404


def test_get_raises_on_a_status_other_than_200():
    assert http.get("https://a.test/1").body == b"ok"
    FakeManager.created[0].status = 404
    with pytest.raises(RuntimeError, match="HTTP 404"):
        http.get("https://a.test/2")

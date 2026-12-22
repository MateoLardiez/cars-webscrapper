import json
from pathlib import Path
from typing import Any

import pytest

from cars_extractors import asofix, grupoquijada, http
from cars_extractors.asofix import AsofixSite, price_and_currency
from cars_extractors.registry import get_adapter
from cars_extractors.service import get_listing_details, list_listings, site_info

FIXTURES = Path(__file__).parent / "fixtures"
SITE = grupoquijada.SITE
START = "https://grupoquijada.com.ar/usados"
CAR_ID = "f0017a40-70cc-4b9a-a161-f92fed07cbb8"
CAR_URL = f"{START}/{CAR_ID}_renault-kardian-1-0-t-premiere-edition-edc-l24-2025"
API = "https://grupoquijada.com.ar/api/catalog"
BASE_QUERY = "per_page=100&car_condition=used&only_available_stock=true&include_stock_info=true"


def fixture(name: str) -> str:
    return (FIXTURES / name).read_text()


class FakeGet:
    """Answers every GET with the same text and records the URLs asked."""

    def __init__(self, text: str):
        self.text = text
        self.urls: list[str] = []

    def __call__(self, url: str) -> str:
        self.urls.append(url)
        return self.text


def test_cards_come_from_the_api_answer():
    cards = SITE.parse_listing_cards(fixture("asofix_list.json"), START)
    assert cards[0] == {
        "name": "Renault KARDIAN 1.0 T PREMIERE EDITION EDC L24",
        "brand": "Renault",
        "model": "Kardian",
        "link": CAR_URL,
        "year": 2025,
        "km": 30997,
        "transmission": "Automatico",
        "price": 31500000,
        "dedupe_key": f"asofix:{CAR_ID}",
    }
    assert cards[1]["brand"] == "Volkswagen"
    assert cards[1]["transmission"] == "Manual"


def test_name_keeps_the_site_model_while_model_is_canonical():
    answer = json.loads(fixture("asofix_list.json"))
    answer["data"][0].update(brand_name="CITROEN", model_name="C3 AIRCROSS", version="1.2 FEEL")
    card = SITE.parse_listing_cards(json.dumps(answer), START)[0]
    assert (card["brand"], card["model"], card["name"]) == ("Citroën", "C3 Aircross", "Citroën C3 AIRCROSS 1.2 FEEL")

    detail = json.loads(fixture("asofix_detail.json"))
    detail["data"].update(brand="CITROEN", model="C3 AIRCROSS", version="1.2 FEEL")
    details = SITE.parse_listing_details(json.dumps(detail), CAR_URL)
    assert (details["model"], details["name"]) == ("C3 Aircross", "Citroën C3 AIRCROSS 1.2 FEEL")


def test_a_card_priced_in_dollars_keeps_its_price():
    # The API calls it pesos, but the site shows "USD 43.900"
    x3 = SITE.parse_listing_cards(fixture("asofix_list.json"), START)[2]
    assert x3["model"] == "X3"
    assert x3["price"] == 43900


def test_excluded_brands_are_not_cards():
    cards = SITE.parse_listing_cards(fixture("asofix_list.json"), START)
    assert len(cards) == 3
    assert all("G310" not in (c["name"] or "") for c in cards)
    everything = AsofixSite(site_id="x", hostname="grupoquijada.com.ar")
    assert len(everything.parse_listing_cards(fixture("asofix_list.json"), START)) == 4


def test_details_of_one_car():
    assert SITE.parse_listing_details(fixture("asofix_detail.json"), CAR_URL) == {
        "name": "Renault KARDIAN 1.0 T PREMIERE EDITION EDC L24",
        "brand": "Renault",
        "model": "Kardian",
        "year": 2025,
        "km": 30997,
        "price_original": 31500000,
        "currency_original": "ARS",
        "transmission": "Automatico",
        "color": None,
        "characteristics": "1.0 T PREMIERE EDITION EDC L24, Nafta, SUV",
        "link": CAR_URL,
        "dedupe_key": f"asofix:{CAR_ID}",
    }


@pytest.mark.parametrize("change", [{"published": False}, {"deletedAt": "2026-11-01T00:00:00.000Z"}])
def test_an_unpublished_car_is_not_a_listing(change):
    answer = json.loads(fixture("asofix_detail.json"))
    answer["data"].update(change)
    with pytest.raises(ValueError, match="not available"):
        SITE.parse_listing_details(json.dumps(answer), CAR_URL)


@pytest.mark.parametrize("sale_price, expected", [
    (31500000, (31500000, "ARS")),
    (43900, (43900, "USD")),
    (999999, (999999, "USD")),
    (1000000, (1000000, "ARS")),
    (0, (None, None)),
    (None, (None, None)),
])
def test_currency_follows_what_the_site_shows(sale_price, expected):
    assert price_and_currency(sale_price) == expected


def test_next_page_until_the_last():
    text = fixture("asofix_list.json")  # page 1 of 25
    assert SITE.next_page_url(text, START + "?max_km=50000") == START + "?max_km=50000&page=2"
    last = json.dumps({"data": [], "pagination": {"page": 25, "pages": 25}})
    assert SITE.next_page_url(last, START + "?page=25") is None
    empty = json.dumps({"data": [], "pagination": {"total": 0, "page": 1, "pages": 0}})
    assert SITE.next_page_url(empty, START) is None


def test_only_checked_filters_go_in_the_results_url():
    url = SITE.filtered_url(START, {"min_price": 100, "max_price": 200, "min_km": 10, "max_km": 50000,
                                    "transmission": "automatic", "brand": "Renault", "model": "Kwid"})
    assert url == START + "?min_km=10&max_km=50000&transmission=automatic"


def test_fetch_results_page_translates_the_filters():
    get = FakeGet(fixture("asofix_list.json"))
    SITE.fetch(START + "?min_km=10&max_km=50000&transmission=manual&page=3", get=get)
    assert get.urls == [f"{API}?page=3&{BASE_QUERY}&from_kms=10&to_kms=50000&car_transmission=MANUAL"]


def test_fetch_results_page_without_filters():
    get = FakeGet(fixture("asofix_list.json"))
    SITE.fetch(START, get=get)
    assert get.urls == [f"{API}?page=1&{BASE_QUERY}"]


def test_fetch_car_page_asks_its_id():
    get = FakeGet(fixture("asofix_detail.json"))
    text = SITE.fetch(CAR_URL, get=get)
    assert get.urls == [f"{API}/{CAR_ID}"]
    assert SITE.parse_listing_details(text, CAR_URL)["year"] == 2025


def test_fetch_rejects_other_pages():
    with pytest.raises(ValueError):
        SITE.fetch("https://grupoquijada.com.ar/0km", get=FakeGet("{}"))


class FakeSend:
    """Answers each GET with the next (status, body), or raises it."""

    def __init__(self, *answers: Any):
        self.answers = list(answers)
        self.calls = 0

    def __call__(self, url: str) -> tuple[int, bytes]:
        self.calls += 1
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


OK = (200, b'{"data": []}')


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


def get(send: FakeSend, time: FakeTime) -> str:
    return asofix._get(f"{API}/x", send=send, sleep=time.sleep, clock=time.clock)


def test_get_waits_the_crawl_delay_between_requests():
    time = FakeTime()
    assert get(FakeSend(OK), time) == '{"data": []}'
    get(FakeSend(OK), time)
    assert time.waits == [asofix.CRAWL_DELAY_SECONDS, asofix.CRAWL_DELAY_SECONDS]


@pytest.mark.parametrize("first", [(503, b""), (429, b""), ConnectionError("reset")])
def test_a_transient_failure_is_retried_once(first):
    send = FakeSend(first, OK)
    time = FakeTime()
    assert get(send, time) == '{"data": []}'
    assert send.calls == 2
    # The retry delay already covers the crawl delay: its turn adds no wait
    assert time.waits == [asofix.CRAWL_DELAY_SECONDS, http.RETRY_DELAY_SECONDS, 0.0]


def test_a_second_failure_raises():
    with pytest.raises(RuntimeError, match="HTTP 503"):
        asofix._get(f"{API}/x", send=FakeSend((503, b""), (503, b"")), sleep=lambda _s: None)


def test_a_client_error_is_not_retried():
    send = FakeSend((404, b""))
    with pytest.raises(RuntimeError, match="HTTP 404"):
        asofix._get(f"{API}/x", send=send, sleep=lambda _s: None)
    assert send.calls == 1


def test_only_a_catalog_answer_is_a_results_page():
    assert SITE.is_results_page(json.dumps({"data": [], "pagination": {}}))
    assert not SITE.is_results_page("<html></html>")
    assert not SITE.is_results_page(fixture("asofix_detail.json"))
    assert not SITE.is_results_page("[]")


def test_registered_by_hostname():
    assert get_adapter(START) is grupoquijada
    assert get_adapter(CAR_URL) is grupoquijada
    assert get_adapter("https://grupoquijada.com.ar/") is None
    assert site_info(START) == {"supported": True, "currency": "ARS"}


def test_service_uses_the_adapter_fetch(monkeypatch):
    requested: list[str] = []

    def fake_fetch(url: str) -> str:
        requested.append(url)
        return fixture("asofix_detail.json") if "/usados/" in url else fixture("asofix_list.json")

    monkeypatch.setattr(grupoquijada, "fetch", fake_fetch)
    listed = list_listings(START, {"max_km": 50000, "max_price": 30000000})
    assert requested == [START + "?max_km=50000"]
    assert len(listed["listings"]) == 3
    assert all(card["currency"] == "ARS" for card in listed["listings"])
    assert listed["next_page_url"] == START + "?max_km=50000&page=2"
    details = get_listing_details([CAR_URL])
    assert details["results"][0]["listing"]["link"] == CAR_URL


def test_search_with_no_cars_is_an_empty_result(monkeypatch):
    empty = json.dumps({"data": [], "pagination": {"total": 0, "page": 1, "pages": 0}})
    monkeypatch.setattr(grupoquijada, "fetch", lambda url: empty)
    assert list_listings(START) == {"supported": True, "url_used": START, "listings": [], "next_page_url": None}

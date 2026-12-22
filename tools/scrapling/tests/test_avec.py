import json
from pathlib import Path

import pytest

from cars_extractors import avec
from cars_extractors.errors import ListingGone
from cars_extractors.registry import get_adapter
from cars_extractors.service import get_listing_details, list_listings

FIXTURES = Path(__file__).parent / "fixtures"
SITE = avec.SITE
START = "https://avec.com.ar/usados"
CAR_ID = "0468190b-234f-4875-ba51-a7325bcb45f1"
CAR_URL = f"{START}/{CAR_ID}"
LOTS = ("car_lot_id%5B%5D=e672cac3-7b4a-4fe3-89f6-a5e114820751"
        "&car_lot_id%5B%5D=c9e3985a-dba3-4124-b0f8-2de48882a558")


def fixture(name: str) -> str:
    return (FIXTURES / name).read_text()


def answers(urls: list[str]):
    """A GET that records the URL and answers like the site does."""

    def get(url: str) -> str:
        urls.append(url)
        return fixture("avec_list.json" if "/api/" in url else "avec_detail.html")

    return get


def test_results_ask_only_the_stock_of_the_site():
    urls: list[str] = []
    SITE.fetch(START + "?max_km=50000", get=answers(urls))
    assert urls == [
        "https://avec.com.ar/api/catalog?page=1&per_page=100&car_condition=used"
        f"&only_available_stock=true&include_stock_info=true&{LOTS}&to_kms=50000"
    ]


def test_card_links_are_the_car_pages_of_the_site():
    cards = SITE.parse_listing_cards(fixture("avec_list.json"), START)
    assert [c["link"] for c in cards] == [f"{START}/027d0336-22d5-4635-b9e2-f6f6a65c1230", CAR_URL]


def test_card_dedupe_key_is_the_one_of_the_details():
    cards = SITE.parse_listing_cards(fixture("avec_list.json"), START)
    assert [c["dedupe_key"] for c in cards] == [f"asofix:{c['link'].rsplit('/', 1)[-1]}" for c in cards]


def test_car_details_are_read_from_the_car_page():
    urls: list[str] = []
    text = SITE.fetch(CAR_URL, get=answers(urls))
    assert urls == [CAR_URL]
    assert SITE.parse_listing_details(text, CAR_URL) == {
        "name": "Fiat CRONOS 1.3 GSE PRECISION CVT L23",
        "brand": "Fiat",
        "model": "Cronos",
        "year": 2023,
        "km": 15893,
        "price_original": 23900000,
        "currency_original": "ARS",
        "transmission": "Automatico",
        "color": None,
        "characteristics": "1.3 GSE PRECISION CVT L23, Nafta, Sedán",
        "link": CAR_URL,
        # Same key as the other Asofix sites, so a shared car is saved once
        "dedupe_key": f"asofix:{CAR_ID}",
    }


def test_the_missing_car_page_means_the_car_is_gone():
    # The site answers 200 with this page for a car that does not exist
    page = "<html><head><title>Auto no encontrado - Avec</title></head></html>"
    with pytest.raises(ListingGone):
        SITE.fetch(CAR_URL, get=lambda _url: page)


def test_any_other_page_without_a_car_is_a_read_error():
    with pytest.raises(ValueError, match="No car data") as error:
        SITE.fetch(CAR_URL, get=lambda _url: "<html><body>Something else</body></html>")
    assert not isinstance(error.value, ListingGone)


def test_registered_by_hostname():
    assert get_adapter(START) is avec
    assert get_adapter(CAR_URL) is avec


def test_service_returns_listings_of_the_site(monkeypatch):
    urls: list[str] = []
    monkeypatch.setattr(avec, "fetch", lambda url: SITE.fetch(url, get=answers(urls)))
    listed = list_listings(START)
    details = get_listing_details([listed["listings"][1]["link"]])
    assert avec.SITE_ID == "avec"
    assert details["results"][0]["listing"]["link"] == CAR_URL
    assert json.dumps(details)  # the CLI prints it as JSON

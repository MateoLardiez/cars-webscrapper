import json
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest

from cars_extractors import caballito
from cars_extractors.registry import get_adapter, get_link_adapter
from cars_extractors.service import get_listing_details, list_listings

FIXTURES = Path(__file__).parent / "fixtures"
LIST_TEXT = (FIXTURES / "caballito_list.json").read_text(encoding="utf-8")
DETAIL_TEXT = (FIXTURES / "caballito_detail.json").read_text(encoding="utf-8")
FIT_URL = "https://www.caballitoautomotores.com/producto/honda-fit-1-4-2/"
CRV_URL = "https://www.caballitoautomotores.com/producto/honda-cr-v-1-5t-blanca/"


def products(text: str) -> list[dict]:
    return json.loads(text)


def test_results_and_product_urls_use_the_adapter():
    assert get_adapter(caballito.START_URL) is caballito
    assert get_link_adapter(FIT_URL) is caballito
    assert get_adapter("https://www.caballitoautomotores.com/nosotros/") is None


@pytest.mark.parametrize("url, request_made", [
    (caballito.START_URL, f"{caballito.API_URL}?per_page=100&page=1&_fields=id%2Cname%2Cpermalink%2Cshort_description%2Cattributes"),
    (FIT_URL, f"{caballito.API_URL}?slug=honda-fit-1-4-2&_fields=id%2Cname%2Cpermalink%2Cshort_description%2Cattributes"),
])
def test_fetch_asks_the_store_api_for_the_page(url, request_made):
    sent = []

    def send(api_url: str) -> tuple[int, bytes]:
        sent.append(api_url)
        return 200, b"[]"

    caballito.fetch(url, send=send)

    assert sent == [request_made]


@pytest.mark.parametrize("url", [
    "https://www.caballitoautomotores.com/usados/otra-cosa/",
    "https://www.caballitoautomotores.com/producto/../../wp-admin/",
    "https://www.caballitoautomotores.com/producto/",
])
def test_fetch_rejects_other_pages_without_a_request(url):
    with pytest.raises(ValueError):
        caballito.fetch(url, send=lambda *_: pytest.fail("no request expected"))


def test_the_stock_is_read_page_by_page_until_a_short_page():
    pages = [[{"id": n} for n in range(100)], [{"id": 1}, {"id": 2}, {"id": 3}]]
    sent = []

    def send(api_url: str) -> tuple[int, bytes]:
        sent.append(api_url)
        return 200, json.dumps(pages.pop(0)).encode()

    text = caballito.fetch(caballito.START_URL, send=send)

    assert len(json.loads(text)) == 103
    assert [parse_qs(urlparse(url).query)["page"] for url in sent] == [["1"], ["2"]]


def test_a_store_that_keeps_answering_full_pages_is_an_error():
    full_page = json.dumps([{"id": n} for n in range(caballito.STOCK_LIMIT)]).encode()

    with pytest.raises(RuntimeError, match="More than"):
        caballito.fetch(caballito.START_URL, send=lambda _url: (200, full_page))


def test_a_failed_request_is_an_error():
    with pytest.raises(RuntimeError, match="HTTP 503"):
        caballito.fetch(caballito.START_URL, send=lambda _url: (503, b""))


def test_cards_are_the_cars_of_the_stock_in_their_currency():
    cards = caballito.parse_listing_cards(LIST_TEXT, caballito.START_URL)

    assert [card["name"] for card in cards] == [
        "Honda Fit 1.4", "Nissan Sentra 1.8", "Honda HR-V 1.8 Ex", "Honda CR-V 1.5T Blanca",
    ]
    listing = cards[0].pop("listing")
    assert listing == caballito.parse_listing_details(DETAIL_TEXT, FIT_URL)
    assert cards[0] == {
        "name": "Honda Fit 1.4",
        "brand": "Honda",
        "model": "Fit",
        "link": FIT_URL,
        "year": 2009,
        "km": 118427,
        "transmission": "Automática",
        "price": 13900000,
    }


def test_a_car_without_year_keeps_the_rest():
    hr_v = caballito.parse_listing_cards(LIST_TEXT, caballito.START_URL)[2]

    assert (hr_v["brand"], hr_v["model"], hr_v["year"], hr_v["km"]) == ("Honda", "HR-V", None, 182000)
    assert hr_v["price"] == 23900000


def test_a_card_in_dollars_keeps_its_price():
    crv = caballito.parse_listing_cards(LIST_TEXT, caballito.START_URL)[3]

    assert crv["price"] == 36500
    assert (crv["listing"]["price_original"], crv["listing"]["currency_original"]) == (36500, "USD")


def test_details_of_a_car():
    assert caballito.parse_listing_details(DETAIL_TEXT, FIT_URL) == {
        "name": "Honda Fit 1.4",
        "brand": "Honda",
        "model": "Fit",
        "year": 2009,
        "km": 118427,
        "price_original": 13900000,
        "currency_original": "ARS",
        "transmission": "Automática",
        "color": "Dorado",
        "characteristics": "Hatchback, Nafta",
        "link": FIT_URL,
    }


def test_details_of_a_car_in_dollars_keep_the_currency():
    text = json.dumps([products(LIST_TEXT)[3]])

    listing = caballito.parse_listing_details(text, CRV_URL)

    assert (listing["price_original"], listing["currency_original"]) == (36500, "USD")


def test_a_motorcycle_is_not_a_car():
    text = json.dumps([products(LIST_TEXT)[4]])

    result = get_listing_details(
        ["https://www.caballitoautomotores.com/producto/cake-kalk-ink/"],
        fetch_html=lambda _url: text,
    )

    assert result["results"][0]["error"].startswith("ListingGone: Not a car")
    assert result["results"][0]["gone"] is True


def test_a_product_the_store_does_not_list_is_gone():
    result = get_listing_details([FIT_URL], fetch_html=lambda _url: "[]")

    assert result["results"][0]["gone"] is True


def test_an_answer_that_is_not_a_products_list_is_not_gone():
    result = get_listing_details([FIT_URL], fetch_html=lambda _url: "{}")

    assert "error" in result["results"][0]
    assert "gone" not in result["results"][0]


def test_there_is_no_next_page_to_follow():
    assert caballito.next_page_url(LIST_TEXT, caballito.START_URL) is None


def test_a_search_without_cars_is_an_empty_list():
    result = list_listings(caballito.START_URL, fetch_html=lambda _url: "[]")

    assert result["listings"] == []
    assert result["next_page_url"] is None


def test_listings_carry_the_card_currency():
    result = list_listings(caballito.START_URL, fetch_html=lambda _url: LIST_TEXT)

    assert {listing["currency"] for listing in result["listings"]} == {"ARS"}
    assert len(result["listings"]) == 4

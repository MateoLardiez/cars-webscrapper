from pathlib import Path

import pytest

from cars_extractors import giroautomotor
from cars_extractors.errors import ListingGone
from cars_extractors.giroautomotor import (
    fetch,
    filtered_url,
    next_page_url,
    parse_listing_cards,
    parse_listing_details,
)
from cars_extractors.registry import get_adapter, get_link_adapter
from cars_extractors.service import get_listing_details, list_listings

FIXTURES = Path(__file__).parent / "fixtures"
BASE = "https://www.giroautomotor.com"
SITEMAP = f"{BASE}/sitemap.xml"
BRAND_URL = f"{BASE}/marca/chevrolet"
CAR_URL = f"{BASE}/auto/ford-fiesta-kd-se-1-6-16v-2015-152"


def fixture(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def car_page(old: str, new: str) -> str:
    html = fixture("giroautomotor_detail.html")
    assert old in html
    return html.replace(old, new)


@pytest.mark.parametrize("url", [SITEMAP, BRAND_URL, CAR_URL])
def test_the_pages_read_belong_to_the_adapter(url):
    assert get_adapter(url) is giroautomotor
    assert get_link_adapter(url) is giroautomotor


def test_the_sitemap_has_no_cards_and_leads_to_the_first_brand():
    result = list_listings(SITEMAP, fetch_html=lambda _url: fixture("giroautomotor_sitemap.xml"))
    assert result["listings"] == []
    assert result["next_page_url"] == BRAND_URL


def test_cards_of_a_brand_page():
    cards = parse_listing_cards(fixture("giroautomotor_brand.html"), BRAND_URL)
    assert [c["model"] for c in cards] == ["Onix", "Cruze", "Tracker"]
    assert cards[0] == {
        "name": "Chevrolet Onix Plus LT 1.0 Turbo MT",
        "brand": "Chevrolet",
        "model": "Onix",
        "link": f"{BASE}/auto/chevrolet-onix-plus-lt-1-0-turbo-mt-2025-76",
        "year": 2025,
        "km": 34000,
        "transmission": None,
        "price": 25700000,
    }


def test_a_sold_card_is_left_out():
    html = fixture("giroautomotor_brand.html").replace("badge reservado", "badge vendido")
    assert [c["model"] for c in parse_listing_cards(html, BRAND_URL)] == ["Onix", "Cruze"]


def test_a_price_in_dollars_is_kept_on_the_card():
    html = fixture("giroautomotor_brand.html").replace(">$ 25.700.000<", ">U$D 18.000<")
    assert parse_listing_cards(html, BRAND_URL)[0]["price"] == 18000


def test_a_price_in_another_currency_is_left_out_of_the_card():
    html = fixture("giroautomotor_brand.html").replace(">$ 25.700.000<", ">€ 18.000<")
    assert parse_listing_cards(html, BRAND_URL)[0]["price"] is None


def test_brand_pages_are_walked_in_alphabetical_order():
    html = fixture("giroautomotor_brand.html")
    assert next_page_url(html, BRAND_URL) == f"{BASE}/marca/citroen"
    assert next_page_url(html, f"{BASE}/marca/fiat") == f"{BASE}/marca/volkswagen"
    assert next_page_url(html, f"{BASE}/marca/volkswagen") is None


def search_requests(start: str, filters: dict | None) -> list[str]:
    """The URLs a whole search reads, following `next_page_url` as the pipeline does."""
    requested: list[str] = []

    def send(url: str) -> str:
        requested.append(url)
        return fixture("giroautomotor_sitemap.xml") if "sitemap.xml" in url else fixture("giroautomotor_brand.html")

    url: str | None = start
    while url:
        url = list_listings(url, filters, fetch_html=send).get("next_page_url")
    return requested


def test_the_brand_filter_goes_in_the_url_only_when_there_is_one():
    assert filtered_url(SITEMAP, {"min_km": 10}) == SITEMAP
    assert filtered_url(SITEMAP, {"brand": "Chevrolet"}) == f"{SITEMAP}?brand=Chevrolet"


def test_a_brand_search_reads_the_sitemap_and_that_brand_only():
    assert search_requests(SITEMAP, {"brand": "Volkswagen"}) == [
        f"{SITEMAP}?brand=Volkswagen",
        f"{BASE}/marca/volkswagen?brand=Volkswagen",
    ]


def test_a_search_without_brand_reads_every_brand():
    # The brand pages chain through the brand links of each page, as before
    assert search_requests(SITEMAP, {"min_km": 10}) == [
        SITEMAP,
        f"{BASE}/marca/chevrolet",
        f"{BASE}/marca/citroen",
        f"{BASE}/marca/fiat",
        f"{BASE}/marca/volkswagen",
    ]


def test_a_brand_missing_from_the_sitemap_is_an_empty_result():
    result = list_listings(SITEMAP, {"brand": "Ford"}, fetch_html=lambda _url: fixture("giroautomotor_sitemap.xml"))
    assert result == {
        "supported": True,
        "url_used": f"{SITEMAP}?brand=Ford",
        "listings": [],
        "next_page_url": None,
    }


def test_a_brand_page_without_stock_is_an_empty_result():
    url = f"{BASE}/marca/peugeot"
    result = list_listings(url, fetch_html=lambda _url: '<div class="sin-stock"></div>')
    assert result["listings"] == []
    assert result["next_page_url"] is None


def test_another_page_is_not_a_result():
    result = list_listings(BRAND_URL, fetch_html=lambda _url: "<html><body>Error</body></html>")
    assert "error" in result


def test_details_of_a_car():
    assert parse_listing_details(fixture("giroautomotor_detail.html"), CAR_URL) == {
        "name": "Ford FIESTA KD SE 1.6 16V",
        "brand": "Ford",
        "model": "Fiesta",
        "year": 2015,
        "km": 116000,
        "price_original": 16500000,
        "currency_original": "ARS",
        "transmission": "Manual",
        "color": "Bordo",
        "characteristics": "SE 1.6 16V, Nafta",
        "link": CAR_URL,
    }


def test_json_ld_numbers_with_a_decimal_point_are_not_read_as_thousands():
    html = car_page('"price": 16500000', '"price": "16500000.0"')
    html = html.replace('"value": 116000', '"value": "116000.0"')
    listing = parse_listing_details(html, CAR_URL)
    assert listing["price_original"] == 16500000
    assert listing["km"] == 116000


def test_the_price_keeps_its_currency():
    listing = parse_listing_details(car_page('"priceCurrency": "ARS"', '"priceCurrency": "USD"'), CAR_URL)
    assert listing["currency_original"] == "USD"


def test_a_reserved_car_is_returned_and_says_so():
    html = car_page("big-badge rebajado", "big-badge reservado")
    assert parse_listing_details(html, CAR_URL)["characteristics"] == "SE 1.6 16V, Nafta, Reservado"


def test_a_sold_car_is_gone():
    html = car_page("schema.org/InStock", "schema.org/SoldOut")
    with pytest.raises(ListingGone):
        parse_listing_details(html, CAR_URL)


@pytest.mark.parametrize(
    ("version", "transmission"),
    [("Premier 1.4 Turbo AT", "Automática"), ("LT 1.0 MT", "Manual"), ("SE 1.6 16V", None)],
)
def test_the_version_gives_the_transmission_the_site_left_empty(version, transmission):
    html = car_page('"vehicleTransmission": "Manual",', "").replace("SE 1.6 16V", version)
    assert parse_listing_details(html, CAR_URL)["transmission"] == transmission


def test_a_link_outside_the_site_is_not_kept():
    html = car_page(r'"url": "https:\/\/www.giroautomotor.com', r'"url": "https:\/\/example.com')
    assert parse_listing_details(html, CAR_URL)["link"] == CAR_URL


def test_a_removed_car_is_gone():
    def missing(_url: str) -> str:
        raise RuntimeError("HTTP 404")

    result = get_listing_details([CAR_URL], fetch_html=missing)
    assert result["results"][0]["gone"] is True


@pytest.mark.parametrize(
    "path",
    ["/api.php?action=lista", "/fotos/a.webp", "/auto/../api.php", "/marca/../fotos/a.webp", "/"],
)
def test_only_allowed_pages_are_requested(path):
    requested: list[str] = []

    with pytest.raises(ValueError):
        fetch(f"{BASE}{path}", send=lambda url: requested.append(url) or (200, b""))
    assert requested == []


def test_a_server_error_is_retried_once():
    answers = iter([(503, b""), (200, b"page")])
    assert fetch(CAR_URL, send=lambda _url: next(answers), sleep=lambda _seconds: None) == "page"


def test_a_missing_page_is_not_retried():
    requested: list[str] = []

    with pytest.raises(RuntimeError, match="HTTP 404"):
        fetch(CAR_URL, send=lambda url: requested.append(url) or (404, b""))
    assert requested == [CAR_URL]

from pathlib import Path

import pytest

from cars_extractors import autopremium
from cars_extractors.registry import get_adapter, get_link_adapter
from cars_extractors.service import get_listing_details, list_listings

FIXTURES = Path(__file__).parent / "fixtures"
LIST_HTML = (FIXTURES / "autopremium_list.html").read_text()
DETAIL_HTML = (FIXTURES / "autopremium_detail.html").read_text()
MOTO_HTML = (FIXTURES / "autopremium_moto_detail.html").read_text()

BASE = "https://autopremium.com.ar/vehiculos.php"
CAR_URL = "https://autopremium.com.ar/Ficha/MLA4240628954/alfa-romeo-giulia-2.0-280cv-veloce"
MOTO_URL = "https://autopremium.com.ar/Ficha/MLA2070415023/triumph-scrambler-1200"
EMPTY_HTML = '<html><head><title>Autopremium - Usados Seleccionados</title></head><body></body></html>'


def fake_get(pages: dict[str, str], requested: list[str]):
    def get(url: str) -> str:
        requested.append(url)
        if url not in pages:
            raise RuntimeError("HTTP 404")
        return pages[url]

    return get


def test_registry_handles_the_listing_and_car_pages_on_the_bare_host():
    assert get_adapter(BASE) is autopremium
    assert get_adapter(CAR_URL) is autopremium
    assert get_link_adapter(CAR_URL) is autopremium
    assert get_adapter("https://autopremium.com.ar/contacto.php") is None
    assert get_link_adapter("https://www.autopremium.com.ar/Ficha/MLA1/x") is None


def test_cards():
    cards = autopremium.parse_listing_cards(LIST_HTML, BASE)
    assert len(cards) == 5
    assert cards[0] == {
        "name": "Alfa Romeo Giulia 2.0 280cv Veloce",
        "brand": "Alfa Romeo",
        "model": "Giulia",
        "link": CAR_URL,
        "year": 2023,
        "km": 4000,
        "transmission": None,
        "price": 49900,
    }
    assert (cards[3]["brand"], cards[3]["model"]) == ("Audi", "A1")


def test_card_links_are_car_pages_on_the_bare_host():
    for card in autopremium.parse_listing_cards(LIST_HTML, BASE):
        assert card["link"].startswith("https://autopremium.com.ar/Ficha/MLA")


def test_details():
    assert autopremium.parse_listing_details(DETAIL_HTML, CAR_URL) == {
        "name": "Alfa Romeo Giulia 2.0 280cv Veloce",
        "brand": "Alfa Romeo",
        "model": "Giulia",
        "year": 2023,
        "km": 4000,
        "price_original": 49900,
        "currency_original": "USD",
        "transmission": "Automática",
        "color": "Rojo",
        "characteristics": "Sedán, Nafta",
        "link": CAR_URL,
    }


@pytest.mark.parametrize("html", [
    MOTO_HTML,
    DETAIL_HTML.replace("Autos y camionetas", "Camiones"),
], ids=["motorcycle", "other vehicle type"])
def test_a_vehicle_that_is_not_a_car_is_gone(html):
    result = get_listing_details([MOTO_URL], fetch_html=lambda _url: html)

    assert result["results"][0]["error"].startswith("ListingGone: Not a car")
    assert result["results"][0]["gone"] is True


def test_a_page_without_a_vehicle_type_could_not_be_read():
    html = DETAIL_HTML.replace("Tipo de vehículo", "Otro dato")
    result = get_listing_details([CAR_URL], fetch_html=lambda _url: html)

    assert result["results"][0]["error"].startswith("ValueError")
    assert "gone" not in result["results"][0]


def test_fetch_reads_every_results_page_until_an_empty_one():
    requested: list[str] = []
    pages = {
        BASE: LIST_HTML,
        f"{BASE}?_pagi_pg=2": LIST_HTML,
        f"{BASE}?_pagi_pg=3": EMPTY_HTML,
    }
    html = autopremium.fetch(BASE, fake_get(pages, requested))
    # The same two pages twice: each car is still listed once
    assert len(autopremium.parse_listing_cards(html, BASE)) == 5
    assert requested == [BASE, f"{BASE}?_pagi_pg=2", f"{BASE}?_pagi_pg=3"]


def test_a_first_page_without_cards_is_an_error_not_an_empty_stock():
    pages = {BASE: EMPTY_HTML}
    with pytest.raises(ValueError, match="No listing cards"):
        autopremium.fetch(BASE, fake_get(pages, []))
    result = list_listings(BASE, fetch_html=lambda url: autopremium.fetch(url, fake_get(pages, [])))
    assert "No listing cards" in result["error"]


def test_list_listings_returns_the_cards_and_no_next_page():
    pages = {BASE: LIST_HTML, f"{BASE}?_pagi_pg=2": EMPTY_HTML}
    result = list_listings(BASE, fetch_html=lambda url: autopremium.fetch(url, fake_get(pages, [])))
    assert "error" not in result
    assert len(result["listings"]) == 5
    assert all(card["currency"] == "USD" for card in result["listings"])
    assert result["next_page_url"] is None


def test_details_of_a_car_come_through_the_service():
    result = get_listing_details([CAR_URL], fetch_html=lambda url: DETAIL_HTML)
    assert result["results"][0]["listing"]["color"] == "Rojo"


def test_a_missing_car_page_is_gone():
    def missing(url: str) -> str:
        raise RuntimeError("HTTP 404")

    result = get_listing_details([CAR_URL], fetch_html=missing)
    assert result["results"][0]["gone"] is True

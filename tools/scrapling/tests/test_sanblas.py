import json
from pathlib import Path

import pytest

from cars_extractors import sanblas
from cars_extractors.registry import get_adapter, get_link_adapter
from cars_extractors.service import get_listing_details, list_listings

FIXTURES = Path(__file__).parent / "fixtures"
LIST_TEXT = (FIXTURES / "sanblas_list.json").read_text(encoding="utf-8")
DETAIL_TEXT = (FIXTURES / "sanblas_detail.json").read_text(encoding="utf-8")
CAR_URL = "https://www.sanblasauto.com.ar/conocelo.html?id=195"


def detail(**changes) -> str:
    """The car answer of the fixture with some fields changed."""
    answer = json.loads(DETAIL_TEXT)
    answer["Auto"].update(changes)
    return json.dumps(answer)


def test_results_and_car_urls_use_the_adapter():
    assert get_adapter(sanblas.START_URL) is sanblas
    assert get_link_adapter(CAR_URL) is sanblas
    assert get_adapter("https://www.sanblasauto.com.ar/nosotros.html") is None


@pytest.mark.parametrize("url, request_made", [
    (sanblas.START_URL, ("GET", f"{sanblas.API_URL}?pagina=1&en_stock=false&limite=12")),
    (f"{sanblas.START_URL}?pagina=2", ("GET", f"{sanblas.API_URL}?pagina=2&en_stock=false&limite=12")),
    (CAR_URL, ("POST", f"{sanblas.API_URL}?id=195")),
])
def test_fetch_asks_the_api_what_the_site_page_asks(url, request_made):
    sent = []

    def send(method: str, api_url: str) -> tuple[int, bytes]:
        sent.append((method, api_url))
        return 200, b"{}"

    sanblas.fetch(url, send=send)

    assert sent == [request_made]


@pytest.mark.parametrize("url", [
    "https://www.sanblasauto.com.ar/conocelo.html",
    "https://www.sanblasauto.com.ar/conocelo.html?id=abc",
    "https://www.sanblasauto.com.ar/index.html",
])
def test_fetch_rejects_other_pages_without_a_request(url):
    with pytest.raises(ValueError):
        sanblas.fetch(url, send=lambda *_: pytest.fail("no request expected"))


@pytest.mark.parametrize("status", [429, 503])
def test_fetch_retries_a_transient_failure_once(status):
    answers = [(status, b""), (200, b"{}")]

    assert sanblas.fetch(CAR_URL, send=lambda *_: answers.pop(0), sleep=lambda _s: None) == "{}"
    assert answers == []


def test_a_redirect_of_the_api_is_an_error_and_not_a_missing_car():
    result = get_listing_details(
        [CAR_URL], fetch_html=lambda url: sanblas.fetch(url, send=lambda *_: (302, b""))
    )

    assert result["results"][0] == {"url": CAR_URL, "error": "RuntimeError: HTTP 302"}


def test_cards_of_a_results_answer():
    cards = sanblas.parse_listing_cards(LIST_TEXT, sanblas.START_URL)

    assert cards[1] == {
        "name": "CHEVROLET ONIX 1.4 LTZ",
        "brand": "Chevrolet",
        "model": "Onix",
        "link": CAR_URL,
        "year": 2013,
        "km": 132000,
        "transmission": "Manual",
        "price": 14400000,  # the discounted one
    }
    assert [(c["brand"], c["model"]) for c in cards] == [
        ("BMW", "Serie 1"), ("Chevrolet", "Onix"), ("Citroën", "C3"),
    ]
    assert cards[0]["transmission"] == "Automática"


def test_a_card_in_dollars_keeps_its_price():
    assert sanblas.parse_listing_cards(LIST_TEXT, sanblas.START_URL)[0]["price"] == 52500


def test_details_of_a_car():
    assert sanblas.parse_listing_details(DETAIL_TEXT, CAR_URL) == {
        "name": "CHEVROLET ONIX 1.4 LTZ",
        "brand": "Chevrolet",
        "model": "Onix",
        "year": 2013,
        "km": 132000,
        "price_original": 14400000,
        "currency_original": "ARS",
        "transmission": "Manual",
        "color": "Blanco",
        "characteristics": "Hatchback, Nafta, Rebajado",
        "link": CAR_URL,
    }


def test_the_list_price_is_used_without_an_active_discount():
    listing = sanblas.parse_listing_details(detail(TieneDescuentoActivo=False), CAR_URL)

    assert listing["price_original"] == 15100000


def test_a_price_in_dollars_keeps_its_currency():
    text = detail(Moneda={"Simbolo": "U$D"}, TieneDescuentoActivo=False, Precio=18300.0)

    listing = sanblas.parse_listing_details(text, CAR_URL)

    assert (listing["price_original"], listing["currency_original"]) == (18300, "USD")


@pytest.mark.parametrize("changes", [
    {"MuestraPrecio": False},
    {"Moneda": {"Simbolo": "€"}},
    {"PrecioDescuento": 0.0},
])
def test_a_price_the_page_does_not_give_is_left_out(changes):
    listing = sanblas.parse_listing_details(detail(**changes), CAR_URL)

    assert (listing["price_original"], listing["currency_original"]) == (None, None)


@pytest.mark.parametrize("text", [detail(Publicado=False), '{"Auto": null}'])
def test_a_car_no_longer_offered_is_gone(text):
    result = get_listing_details([CAR_URL], fetch_html=lambda _url: text)

    assert result["results"][0]["gone"] is True


def test_an_answer_without_a_car_is_not_gone():
    result = get_listing_details([CAR_URL], fetch_html=lambda _url: "{}")

    assert "error" in result["results"][0]
    assert "gone" not in result["results"][0]


def test_the_pages_are_followed_up_to_the_last_one():
    second = f"{sanblas.START_URL}?pagina=2"

    assert sanblas.next_page_url(LIST_TEXT, sanblas.START_URL) == second
    assert sanblas.next_page_url(LIST_TEXT, second) is None


def test_a_search_without_cars_is_an_empty_list():
    result = list_listings(
        sanblas.START_URL, fetch_html=lambda _url: '{"Paginas": 0, "Total": 0, "Articulos": []}'
    )

    assert result["listings"] == []
    assert result["next_page_url"] is None


def test_an_answer_that_is_not_a_results_one_is_an_error():
    result = list_listings(sanblas.START_URL, fetch_html=lambda _url: "{}")

    assert result["error"].startswith("ValueError: No listing cards found")

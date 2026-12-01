from pathlib import Path

import pytest

from cars_extractors import autocity
from cars_extractors.registry import get_adapter
from cars_extractors.service import get_listing_details, list_listings

FIXTURES = Path(__file__).parent / "fixtures"
LIST_HTML = (FIXTURES / "autocity_list.html").read_text()
DETAIL_HTML = (FIXTURES / "autocity_detail.html").read_text()

BASE = "https://autocity.com.ar/catalogo/usados/"
CAR_URL = f"{BASE}m-fiat/m-palio/1-6-essence-5p-l12/"
EMPTY_HTML = '<html><body><p class="woocommerce-result-count">0 resultados</p></body></html>'


def fake_get(pages: dict[str, str], requested: list[str]):
    def get(url: str) -> str:
        requested.append(url)
        if url not in pages:
            raise RuntimeError("HTTP 404")
        return pages[url]

    return get


def test_registry_handles_only_the_used_catalog():
    assert get_adapter(BASE) is autocity
    assert get_adapter(CAR_URL) is autocity
    assert get_adapter("https://autocity.com.ar/catalogo/nuevos/") is None


def test_cards():
    cards = autocity.parse_listing_cards(LIST_HTML, BASE)
    assert len(cards) == 3
    # The "Oportunidad" label is not taken for the version
    assert cards[0] == {
        "name": "Fiat Palio 1.6 Essence 5p L12",
        "brand": "Fiat",
        "model": "Palio",
        "link": CAR_URL,
        "year": 2013,
        "km": 140500,
        "transmission": "Manual",
        "price": 13249999,
    }
    assert (cards[1]["brand"], cards[1]["model"]) == ("Ford", "EcoSport")


def test_card_with_a_dollar_price_has_no_price():
    assert autocity.parse_listing_cards(LIST_HTML, BASE)[2]["price"] is None


def test_details():
    assert autocity.parse_listing_details(DETAIL_HTML, CAR_URL) == {
        "name": "Fiat Palio 1.6 Essence 5p L12",
        "brand": "Fiat",
        "model": "Palio",
        "year": 2013,
        "km": 140500,
        "price_original": 13249999,
        "currency_original": "ARS",
        "transmission": "Manual",
        "color": "Blanco",
        "characteristics": "1.6 Essence 5p L12, Nafta, Hatchback",
        "link": CAR_URL,
    }


def test_details_read_the_visible_dollar_price_not_the_converted_one():
    html = DETAIL_HTML.replace("</span>$ 13.249.999", "</span>USD 54.900")
    listing = autocity.parse_listing_details(html, CAR_URL)
    assert (listing["price_original"], listing["currency_original"]) == (54900, "USD")


def test_details_without_color():
    html = DETAIL_HTML.replace("140.500 km   | Blanco", "140.500 km   |")
    assert autocity.parse_listing_details(html, CAR_URL)["color"] is None


def test_details_link_is_the_page_that_answered():
    # A removed car can be redirected to a similar one: link and data must match
    listing = autocity.parse_listing_details(DETAIL_HTML, f"{BASE}m-fiat/m-palio/1-6-essence/")
    assert listing["link"] == CAR_URL


def test_details_of_another_page_is_an_error():
    with pytest.raises(ValueError, match="not available"):
        autocity.parse_listing_details(LIST_HTML, CAR_URL)


@pytest.mark.parametrize(
    "filters, expected",
    [
        ({}, BASE),
        ({"brand": "Ford"}, f"{BASE}m-ford/"),
        ({"brand": "Citroën"}, f"{BASE}m-citroen/"),
        ({"brand": "Peugeot", "model": "208"}, f"{BASE}m-peugeot/m-208/"),
        ({"brand": "Ford", "model": "EcoSport"}, f"{BASE}m-ford/m-eco-sport/"),
        ({"brand": "Chevrolet", "model": "S10"}, f"{BASE}m-chevrolet/m-s-10/"),
        # The site keeps C3 Aircross and Corolla Cross apart, the search does not
        ({"brand": "Citroën", "model": "C3"}, f"{BASE}m-citroen/"),
        ({"brand": "Toyota", "model": "Corolla"}, f"{BASE}m-toyota/"),
        ({"model": "208"}, BASE),
        ({"min_km": 1000}, f"{BASE}?kms=1000-9999999"),
        ({"max_km": 60000}, f"{BASE}?kms=0-60000"),
        ({"transmission": "manual"}, f"{BASE}?t=manual"),
        ({"transmission": "automatic"}, f"{BASE}?t=autom%C3%A1tico"),
        # The site converts dollar prices at its own rate: price is not sent
        ({"min_price": 1, "max_price": 2}, BASE),
    ],
)
def test_filtered_url(filters, expected):
    assert autocity.filtered_url(BASE, filters) == expected


def test_filtered_url_keeps_what_the_url_already_has():
    url = f"{BASE}m-fiat/?t=manual"
    assert autocity.filtered_url(url, {"brand": "Ford", "transmission": "automatic"}) == url


def test_next_page():
    url = f"{BASE}?t=manual"
    assert autocity.next_page_url(LIST_HTML, url) == f"{BASE}page/2/?t=manual"


def test_next_page_from_a_later_page():
    assert autocity.next_page_url(LIST_HTML, f"{BASE}m-ford/page/2/") == f"{BASE}m-ford/page/3/"


def test_last_page_has_no_next():
    assert autocity.next_page_url(LIST_HTML, f"{BASE}page/22/") is None


def test_missing_model_page_falls_back_to_the_brand_page():
    requested: list[str] = []
    get = fake_get({f"{BASE}m-honda/page/2/?t=manual": LIST_HTML}, requested)
    assert autocity.fetch(f"{BASE}m-honda/m-hr-v/page/2/?t=manual", get=get) == LIST_HTML
    assert requested == [f"{BASE}m-honda/m-hr-v/page/2/?t=manual", f"{BASE}m-honda/page/2/?t=manual"]


def test_missing_brand_page_falls_back_to_the_whole_catalog():
    requested: list[str] = []
    get = fake_get({BASE: LIST_HTML}, requested)
    assert autocity.fetch(f"{BASE}m-jeep/m-renegade/", get=get) == LIST_HTML
    assert requested == [f"{BASE}m-jeep/m-renegade/", f"{BASE}m-jeep/", BASE]


def test_missing_car_page_does_not_fall_back():
    requested: list[str] = []
    with pytest.raises(RuntimeError, match="HTTP 404"):
        autocity.fetch(CAR_URL, get=fake_get({}, requested))
    assert requested == [CAR_URL]


def test_other_errors_do_not_fall_back():
    def get(url: str) -> str:
        raise RuntimeError("HTTP 500")

    with pytest.raises(RuntimeError, match="HTTP 500"):
        autocity.fetch(f"{BASE}m-ford/", get=get)


def test_get_retries_a_transient_failure_once():
    answers = [(503, b""), (200, "Transmisión".encode())]
    assert autocity._get(BASE, send=lambda _url: answers.pop(0), sleep=lambda _s: None) == "Transmisión"


def test_get_does_not_retry_a_404():
    answers = [(404, b"")]
    with pytest.raises(RuntimeError, match="HTTP 404"):
        autocity._get(BASE, send=lambda _url: answers.pop(0), sleep=lambda _s: None)


def test_results_with_no_cars_is_not_an_error():
    result = list_listings(BASE, fetch_html=lambda _url: EMPTY_HTML)
    assert result["listings"] == []
    assert result["next_page_url"] is None


def test_service_end_to_end():
    result = list_listings(BASE, {"brand": "Fiat"}, fetch_html=lambda _url: LIST_HTML)
    assert result["url_used"] == f"{BASE}m-fiat/"
    assert result["listings"][0]["currency"] == "ARS"
    details = get_listing_details([CAR_URL], fetch_html=lambda _url: DETAIL_HTML)
    assert details["results"][0]["listing"]["color"] == "Blanco"

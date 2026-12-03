from pathlib import Path

import pytest

from cars_extractors import autonorte
from cars_extractors.registry import get_adapter
from cars_extractors.service import get_listing_details, list_listings

FIXTURES = Path(__file__).parent / "fixtures"
LIST_HTML = (FIXTURES / "autonorte_list.html").read_text()
DETAIL_HTML = (FIXTURES / "autonorte_detail.html").read_text()

BASE = "https://autonortepilar.com.ar/vehiculos"
CAR_URL = f"{BASE}/mercedes-benz-ml-2016-36fe2f17"


def cards_by_slug(html: str = LIST_HTML) -> dict:
    return {c["link"].removeprefix(f"{BASE}/"): c for c in autonorte.parse_listing_cards(html, BASE)}


def test_registry_matches_only_the_vehicle_pages():
    assert get_adapter(BASE) is autonorte
    assert get_adapter(CAR_URL) is autonorte
    assert get_adapter("https://autonortepilar.com.ar/panel") is None


def test_cards_come_from_the_embedded_data_without_motorcycles_or_unavailable_cars():
    # The visible HTML only has one card
    assert list(cards_by_slug()) == [
        "chevrolet-agile-2016-ed1565e9",
        "hyundai-tucson-2018-eab3f548",
        "honda-hrv-2019-00000001",
        "citroen-c-3-2007-00000002",
        "fiat-argo-2020-00000003",
        "suzuki-fun-2010-00000004",
    ]


def test_card_fields():
    assert cards_by_slug()["chevrolet-agile-2016-ed1565e9"] == {
        "name": "Chevrolet Agile 1.4 Ls 5p",
        "brand": "Chevrolet",
        "model": "Agile",
        "link": f"{BASE}/chevrolet-agile-2016-ed1565e9",
        "year": 2016,
        "km": 100300,
        "transmission": "Manual",
        "price": 14000000,
    }


def test_card_price_in_dollars_is_left_out():
    assert cards_by_slug()["hyundai-tucson-2018-eab3f548"]["price"] is None


def test_brand_and_model_are_canonical():
    cards = cards_by_slug()
    assert [(cards[s]["brand"], cards[s]["model"]) for s in (
        "honda-hrv-2019-00000001", "citroen-c-3-2007-00000002", "fiat-argo-2020-00000003",
    )] == [("Honda", "HR-V"), ("Citroën", "C3"), ("Fiat", "Argo")]
    assert cards["fiat-argo-2020-00000003"]["name"] == 'Fiat Argo 1.8 "Precision"'


def test_detail_reads_the_car_of_the_page_and_not_the_similar_ones():
    assert autonorte.parse_listing_details(DETAIL_HTML, CAR_URL) == {
        "name": "Mercedes-Benz Ml 400 Sport At",
        "brand": "Mercedes-Benz",
        "model": "ML",
        "year": 2016,
        "km": 72000,
        "price_original": 46000,
        "currency_original": "USD",
        "transmission": "Automática",
        "color": "Gris",
        "characteristics": "Ml 400 Sport At, Nafta",
        "link": CAR_URL,
    }


def test_sold_car_page_is_an_error():
    # The site answers 200 with only the similar cars
    html = '<script>$_TSR.router={l:$R[1]={vehiculo:null,parecidos:$R[2]=[]}}</script>'
    result = get_listing_details([CAR_URL], fetch_html=lambda _url: html)
    assert "Listing not available" in result["results"][0]["error"]


@pytest.mark.parametrize("old, new", [
    ('estado:"disponible"', 'estado:"vendido"'),
    ('marca:"Mercedes Benz"', 'marca:"Yamaha"'),
])
def test_car_page_of_a_car_that_is_not_offered_is_an_error(old, new):
    with pytest.raises(ValueError):
        autonorte.parse_listing_details(DETAIL_HTML.replace(old, new, 1), CAR_URL)


def test_car_without_a_plain_slug_is_dropped():
    html = LIST_HTML.replace('slug:"chevrolet-agile-2016-ed1565e9"', 'slug:"../../@example.com"')
    assert len(autonorte.parse_listing_cards(html, BASE)) == 5


def test_literal_is_read_as_data():
    value, _end = autonorte._parse_value(
        '$R[0]={a:$R[1]=[1,-2.5,!0,!1,null,void 0],"b c":"x\\ny \\x3C \\u00e9 \\ud83d\\ude97 \\\\"}', 0
    )
    assert value == {"a": [1, -2.5, True, False, None, None], "b c": "x\ny < é 🚗 \\"}


@pytest.mark.parametrize("source", ["alert(1)", "{a:new Date()}", '{a:"open', "[1 2]", "{a 1}"])
def test_literal_with_anything_but_data_is_rejected(source):
    with pytest.raises(ValueError):
        autonorte._parse_value(source, 0)


def test_list_is_one_page_with_the_whole_stock():
    result = list_listings(BASE, fetch_html=lambda _url: LIST_HTML)
    assert len(result["listings"]) == 6
    assert result["next_page_url"] is None
    assert result["listings"][0]["currency"] == "ARS"


def test_empty_stock_is_a_result_with_no_cars():
    html = "<script>$_TSR.router={l:$R[1]=[],ssr:!0}</script>"
    assert list_listings(BASE, fetch_html=lambda _url: html)["listings"] == []


def test_page_without_the_data_is_an_error():
    result = list_listings(BASE, fetch_html=lambda _url: "<html></html>")
    assert result["error"].startswith("ValueError: No listing cards found")

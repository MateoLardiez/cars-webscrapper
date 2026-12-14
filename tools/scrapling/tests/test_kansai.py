import json
from pathlib import Path

import pytest

from cars_extractors import kansai
from cars_extractors.errors import ListingGone
from cars_extractors.kansai import fetch, parse_listing_cards, parse_listing_details
from cars_extractors.registry import get_adapter, get_link_adapter
from cars_extractors.service import get_listing_details, list_listings

FIXTURES = Path(__file__).parent / "fixtures"
START = "https://www.kansai.com.ar/usados"
CAR_URL = "https://www.kansai.com.ar/usado/3076"
API = "https://www.kansai.com.ar/f/process/api.php"


def fixture(name: str) -> str:
    return (FIXTURES / name).read_text()


def car_answer(**changes: object) -> str:
    data = json.loads(fixture("kansai_detail.json"))
    data["usados"][0].update(changes)
    return json.dumps(data)


def test_cards_come_from_the_api_answer():
    cards = parse_listing_cards(fixture("kansai_list.json"), START)
    assert [c["link"] for c in cards][:2] == [
        "https://www.kansai.com.ar/usado/2974",
        "https://www.kansai.com.ar/usado/3043",
    ]
    assert cards[2] == {
        "name": "Renault SANDERO STEPWAY PH2 1.6 ZEN",
        "brand": "Renault",
        "model": "Sandero",
        "link": CAR_URL,
        "year": 2022,
        "km": 114000,
        "transmission": None,
        "price": 20000000,
    }


def test_a_price_in_dollars_is_left_out_of_the_card():
    cards = parse_listing_cards(fixture("kansai_list.json"), START)
    assert [c["price"] for c in cards] == [None, None, 20000000, 37000000, 29000000]


def test_transmission_is_read_only_when_the_version_names_it():
    cards = parse_listing_cards(fixture("kansai_list.json"), START)
    # "7A" on the SW4 is seven seats, not an automatic gearbox
    assert [c["transmission"] for c in cards] == [None, None, None, "Automático", "Manual"]


@pytest.mark.parametrize(
    ("version", "transmission"),
    [
        ("XLS 1.5 CVT", "Automático"),
        ("4X2 DC SR 2.4 TDI 6 AT", "Automático"),
        ("2.8 SRX 6AT", "Automático"),
        ("1.6 COMFORT MT", "Manual"),
        ("GR SPORT IV 2.8 T", None),
        ("MATTE", None),
    ],
)
def test_transmission_words(version: str, transmission: str | None):
    assert parse_listing_details(car_answer(version_modelo=version), CAR_URL)["transmission"] == transmission


def test_brand_and_model_are_canonical():
    cards = parse_listing_cards(fixture("kansai_list.json"), START)
    assert (cards[1]["brand"], cards[1]["model"]) == ("Lexus", "RX")


def test_a_model_split_with_the_version_is_joined():
    answer = car_answer(marca="TOYOTA", modelo="COROLLA", version_modelo="CROSS XEI 2.0")
    assert parse_listing_details(answer, CAR_URL)["model"] == "Corolla Cross"


def test_details_of_one_car():
    assert parse_listing_details(fixture("kansai_detail.json"), CAR_URL) == {
        "name": "Renault SANDERO STEPWAY PH2 1.6 ZEN",
        "brand": "Renault",
        "model": "Sandero",
        "year": 2022,
        "km": 114000,
        "price_original": 20000000,
        "currency_original": "ARS",
        "transmission": None,
        "color": "Bordo",
        "characteristics": "STEPWAY PH2 1.6 ZEN",
        "link": CAR_URL,
    }


@pytest.mark.parametrize(
    ("text", "price", "currency"),
    [
        ("U$S 63.000", 63000, "USD"),
        ("US$63.000", 63000, "USD"),
        ("USD 63.000", 63000, "USD"),
        ("$ 20.000.000", 20000000, "ARS"),
        ("CONSULTAR", None, None),
        ("63.000", None, None),
        ("€ 63.000", None, None),
        ("$0", None, None),
        ("", None, None),
    ],
)
def test_price_and_currency(text: str, price: int | None, currency: str | None):
    details = parse_listing_details(car_answer(precio=text), CAR_URL)
    assert (details["price_original"], details["currency_original"]) == (price, currency)


@pytest.mark.parametrize("answer", ['{"error":false,"usados":[]}', car_answer(activa=False), car_answer(activa="0")])
def test_a_car_removed_or_inactive_is_gone(answer: str):
    with pytest.raises(ListingGone):
        parse_listing_details(answer, CAR_URL)


def test_inactive_cars_have_no_card():
    assert parse_listing_cards(car_answer(activa="0"), START) == []


def test_fetch_reads_the_api():
    asked: list[str] = []

    def get(url: str) -> str:
        asked.append(url)
        return fixture("kansai_list.json")

    fetch(START, get)
    fetch(CAR_URL, get)
    assert asked == [f"{API}?action=read_active", f"{API}?action=getusado&id=3076"]


@pytest.mark.parametrize(
    "url",
    [
        "https://www.kansai.com.ar/modelos",
        "https://www.kansai.com.ar/usado/abc",
        "https://www.kansai.com.ar/usado/1&action=delete",
    ],
)
def test_fetch_rejects_other_pages(url: str):
    with pytest.raises(ValueError):
        fetch(url, lambda _url: pytest.fail("requested"))


def test_an_api_error_is_not_an_empty_result():
    with pytest.raises(RuntimeError):
        fetch(START, lambda _url: '{"error":true,"usados":[]}')


@pytest.mark.parametrize("first", [(503, b""), OSError("reset")])
def test_a_transient_failure_is_retried_once(first: object):
    answers = [first, (200, b"{}")]

    def send(_url: str) -> tuple[int, bytes]:
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    assert kansai._get(API, send, sleep=lambda _s: None) == "{}"


def test_an_http_error_raises():
    with pytest.raises(RuntimeError, match="HTTP 404"):
        kansai._get(API, lambda _url: (404, b""), sleep=lambda _s: None)


def test_registered_for_the_list_and_the_car_pages():
    assert get_adapter(START) is kansai
    assert get_link_adapter(CAR_URL) is kansai


def test_list_and_details_through_the_service():
    listed = list_listings(START, fetch_html=lambda _url: fixture("kansai_list.json"))
    assert listed["next_page_url"] is None
    assert {c["currency"] for c in listed["listings"]} == {"ARS"}

    empty = list_listings(START, fetch_html=lambda _url: '{"error":false,"usados":[]}')
    assert empty["listings"] == []

    gone = get_listing_details([CAR_URL], fetch_html=lambda _url: '{"error":false,"usados":[]}')
    assert gone["results"][0]["gone"] is True

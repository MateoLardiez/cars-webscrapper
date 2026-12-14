"""Toyota Kansai (kansai.com.ar) adapter.

The site is a Vue app with empty HTML: cars come from its public JSON API, only
through its read actions (`read_active` for the list, `getusado` for one car).
The URLs the backend sees are the site's own pages (results: /usados, car:
/usado/<id>). `fetch` turns each one into the API request and returns the JSON.

Prices are text in pesos ("$20.000.000") or dollars ("U$S 63.000"). The site has
no transmission field, so it is read from the version when the version names it.
All cars come in one answer and the backend filters them, so no search filter
goes in the URL.
"""

import json
import re
import time
from typing import Any, Callable
from urllib.parse import urlparse

from scrapling.fetchers import Fetcher

from .catalog import canonical_brand, canonical_model, normalize
from .errors import ListingGone
from .numbers import parse_es_ar_number

SITE_ID = "kansai"
# Every car is read from the one API endpoint: a 404 is the API failing
NOT_FOUND_IS_GONE = False
HOSTNAME = "www.kansai.com.ar"
PATH_PREFIX = "/usados"
CAR_PREFIX = "/usado"
EXTRA_PATH_PREFIXES = (CAR_PREFIX,)
START_URL = f"https://{HOSTNAME}{PATH_PREFIX}"
CARD_CURRENCY = "ARS"
DETAILS_CONCURRENCY = 3  # robots.txt asks for no `Crawl-delay`

API_URL = f"https://{HOSTNAME}/f/process/api.php"
RETRY_DELAY_SECONDS = 2.0

_CAR_PATH = re.compile(rf"{CAR_PREFIX}/(\d+)/?")
# The whole text must be a currency and an amount: anything else has no price
_PRICE = re.compile(r"(?P<currency>u\$s|u\$d|us\$|usd|\$)\s*(?P<amount>\d[\d.]*(?:,\d+)?)")
_CURRENCIES = {"u$s": "USD", "u$d": "USD", "us$": "USD", "usd": "USD", "$": "ARS"}
# "7A" is not here: on the site's SUVs it means seven seats
_AUTOMATIC = re.compile(r"\b(?:\d?at|a/t|cvt|dsg|tiptronic|automatic[oa])\b")
_MANUAL = re.compile(r"\b(?:\d?mt|m/t|manual)\b")

Send = Callable[[str], tuple[int, bytes]]
Get = Callable[[str], str]


def _send(url: str) -> tuple[int, bytes]:
    page = Fetcher.get(url, impersonate="chrome", stealthy_headers=True)
    return page.status, page.body


def _get(url: str, send: Send = _send, sleep: Callable[[float], None] = time.sleep) -> str:
    """The body of an API answer. A network error, 429 or 5xx is retried once."""
    try:
        status, body = send(url)
    except Exception:
        status, body = 0, b""
    if status == 0 or status == 429 or status >= 500:
        sleep(RETRY_DELAY_SECONDS)
        status, body = send(url)  # a second failure raises to the caller
    if status != 200:
        raise RuntimeError(f"HTTP {status}")
    return body.decode("utf-8")


def _car_id(url: str) -> str | None:
    """The car's id when the URL is a car page."""
    match = _CAR_PATH.fullmatch(urlparse(url).path)
    return match.group(1) if match else None


def _cars(text: str) -> list[dict[str, Any]]:
    """The cars of an API answer."""
    answer = json.loads(text)
    if answer.get("error") or not isinstance(answer.get("usados"), list):
        raise RuntimeError("The API answered with an error")
    return answer["usados"]


def fetch(url: str, get: Get = _get) -> str:
    """The API answer (JSON text) for a car page or the results page URL."""
    car_id = _car_id(url)
    if car_id is not None:
        text = get(f"{API_URL}?action=getusado&id={car_id}")
    elif urlparse(url).path.rstrip("/") == PATH_PREFIX:
        text = get(f"{API_URL}?action=read_active")
    else:
        raise ValueError("Not a Kansai results or car page")
    _cars(text)  # an error answer fails here, before it looks like a list of cars
    return text


def is_results_page(text: str) -> bool:
    """Whether the text is a list of cars from the API, even an empty one."""
    try:
        _cars(text)
    except (ValueError, AttributeError, RuntimeError):
        return False
    return True


def _text(value: Any) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def _integer(value: Any) -> int | None:
    number = parse_es_ar_number(_text(value))
    return number if isinstance(number, int) else None


def _price(value: Any) -> tuple[int | None, str | None]:
    match = _PRICE.fullmatch(normalize(_text(value) or ""))
    if match is None:
        return None, None
    amount = _integer(match.group("amount"))
    return (amount, _CURRENCIES[match.group("currency")]) if amount else (None, None)


def _transmission(version: str | None) -> str | None:
    text = normalize(version or "")
    if _AUTOMATIC.search(text):
        return "Automático"
    return "Manual" if _MANUAL.search(text) else None


def _model(brand: str | None, model: str | None, version: str | None) -> str | None:
    """The catalog model. A name may continue in the version ("COROLLA" + "CROSS
    XEI" is a Corolla Cross), so both are matched together first."""
    full = " ".join(p for p in (model, version) if p)
    found = canonical_model(brand, full)
    return found if found != (full or None) else canonical_model(brand, model)


def _is_active(car: dict[str, Any]) -> bool:
    """The list gives "1" and the car answer gives true."""
    return car.get("activa") in ("1", 1, True)


def _common_fields(car: dict[str, Any]) -> dict[str, Any]:
    """The fields both the card and the car page give."""
    brand = canonical_brand(_text(car.get("marca")))
    raw_model = _text(car.get("modelo"))
    version = _text(car.get("version_modelo"))
    return {
        "name": " ".join(p for p in (brand, raw_model, version) if p) or None,
        "brand": brand,
        "model": _model(brand, raw_model, version),
        "year": _integer(car.get("ano")),
        "km": _integer(car.get("km")),
        "transmission": _transmission(version),
    }


def _link(car_id: str) -> str:
    return f"https://{HOSTNAME}{CAR_PREFIX}/{car_id}"


def parse_listing_cards(text: str, base_url: str) -> list[dict[str, Any]]:
    """One card per active car. A price in another currency than CARD_CURRENCY is
    left out: the car page gives it with its currency."""
    cards = []
    for car in _cars(text):
        car_id = _text(car.get("id"))
        if car_id is None or not _is_active(car):
            continue
        price, currency = _price(car.get("precio"))
        cards.append({
            **_common_fields(car),
            "link": _link(car_id),
            "price": price if currency == CARD_CURRENCY else None,
        })
    return cards


def parse_listing_details(text: str, url: str) -> dict[str, Any]:
    """Fields of one car. A removed car is not in the answer."""
    cars = _cars(text)
    if not cars or not _is_active(cars[0]):
        raise ListingGone("Listing not available (removed or inactive)")
    car = cars[0]
    price, currency = _price(car.get("precio"))
    color = _text(car.get("color"))
    parts = [_text(car.get("version_modelo")), _text(car.get("descripcion"))]
    return {
        **_common_fields(car),
        "price_original": price,
        "currency_original": currency,
        "color": color.capitalize() if color else None,
        "characteristics": ", ".join(p for p in parts if p) or None,
        "link": _link(_car_id(url) or str(car.get("id"))),
    }


def next_page_url(text: str, current_url: str) -> str | None:
    """None: one answer has every car."""
    return None

"""San Blas Auto (sanblasauto.com.ar) adapter.

The site is a Vue front over a public JSON API (the DriveIT platform), so nothing
is read from the HTML. The URLs the backend sees are still the site's own pages
(results: /usados.html?pagina=<n>, car: /conocelo.html?id=<id>). `fetch` turns a
results URL into the GET of that page of cars and a car URL into the POST the car
page makes, and returns the JSON answer, which the `parse_*` functions read.

A results answer has the brand, model and transmission only as ids: a card takes
brand and model from the car's title, and the car answer names all three. The API
takes canonical names for no filter, so the whole stock is read (two pages).
"""

import json
import time
from typing import Any, Callable
from urllib.parse import parse_qs, urlencode, urlparse, urlunparse

from scrapling.fetchers import Fetcher

from .catalog import canonical_brand, canonical_model, split_brand_model
from .errors import ListingGone
from .http import fetch as http_fetch

SITE_ID = "sanblas"
# Every car is read from the one API endpoint: a 404 is the API failing
NOT_FOUND_IS_GONE = False
HOSTNAME = "www.sanblasauto.com.ar"
PATH_PREFIX = "/usados.html"
CAR_PATH = "/conocelo.html"
EXTRA_PATH_PREFIXES = (CAR_PATH,)
START_URL = f"https://{HOSTNAME}{PATH_PREFIX}"
CARD_CURRENCY = "ARS"
DETAILS_CONCURRENCY = 3  # the site has no robots.txt, so no `Crawl-delay`
RETRY_DELAY_SECONDS = 2.0

API_URL = "https://jkozloydrb.execute-api.sa-east-1.amazonaws.com/Prod/api/sitio/articulo/usados/1"
PAGE_SIZE = 12  # the API answers no more than this, whatever is asked

# The currency symbol the car page prints
_CURRENCIES = {"$": "ARS", "U$D": "USD"}
# The ids of the site's transmission filter, for the results answer
_TRANSMISSIONS = {1: "Manual", 2: "Automática"}

Send = Callable[[str, str], tuple[int, bytes]]


def _send(method: str, url: str) -> tuple[int, bytes]:
    # A redirect is how the API fails: it leads to a login page
    options = {"impersonate": "chrome", "stealthy_headers": True, "follow_redirects": False}
    if method == "POST":
        page = Fetcher.post(url, data="", headers={"Content-Type": "application/json"}, **options)
    else:
        page = http_fetch(url, follow_redirects=False)
    return page.status, page.body


def _query(url: str) -> dict[str, str]:
    return {name: values[0] for name, values in parse_qs(urlparse(url).query).items()}


def _positive_int(value: Any) -> int | None:
    text = str(value)
    return int(text) if text.isascii() and text.isdigit() and int(text) > 0 else None


def _api_request(url: str) -> tuple[str, str]:
    """Method and API URL that answer a results page or a car page URL."""
    path = urlparse(url).path
    params = _query(url)
    if path == CAR_PATH:
        car_id = _positive_int(params.get("id"))
        if car_id is None:
            raise ValueError("Not a San Blas Auto car page: no id")
        return "POST", f"{API_URL}?{urlencode({'id': car_id})}"
    if path != PATH_PREFIX:
        raise ValueError("Not a San Blas Auto results or car page")
    page = _positive_int(params.get("pagina")) or 1
    return "GET", f"{API_URL}?{urlencode({'pagina': page, 'en_stock': 'false', 'limite': PAGE_SIZE})}"


def fetch(url: str, send: Send = _send, sleep: Callable[[float], None] = time.sleep) -> str:
    """The API answer (JSON text) for a results page or a car page URL. A network
    error, 429 or 5xx is retried once."""
    method, api_url = _api_request(url)
    try:
        status, body = send(method, api_url)
    except Exception:
        status, body = 0, b""
    if status == 0 or status == 429 or status >= 500:
        sleep(RETRY_DELAY_SECONDS)
        status, body = send(method, api_url)  # a second failure raises to the caller
    if status != 200:
        raise RuntimeError(f"HTTP {status}")
    return body.decode("utf-8")


def _answer(text: str) -> dict[str, Any]:
    data = json.loads(text)
    return data if isinstance(data, dict) else {}


def _text(value: Any) -> str | None:
    return " ".join(value.split()) or None if isinstance(value, str) else None


def _display(value: Any) -> str | None:
    """The API writes names in capitals ("GRIS OSCURO")."""
    text = _text(value)
    return text.capitalize() if text else None


def _named(value: Any, key: str = "Nombre") -> str | None:
    """The name of a nested object, which is null in a results answer."""
    return _text(value.get(key)) if isinstance(value, dict) else None


def _integer(value: Any) -> int | None:
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _price(car: dict[str, Any]) -> tuple[int | None, str | None]:
    """The price the car page shows: the discounted one while a discount is active."""
    if car.get("MuestraPrecio") is not True:
        return None, None
    amount = _integer(car.get("PrecioDescuento" if car.get("TieneDescuentoActivo") else "Precio"))
    currency = _CURRENCIES.get(_named(car.get("Moneda"), "Simbolo") or "")
    return (amount, currency) if amount and amount > 0 and currency else (None, None)


def _link(car_id: int) -> str:
    return f"https://{HOSTNAME}{CAR_PATH}?id={car_id}"


def _transmission(car: dict[str, Any]) -> str | None:
    named = _display(_named(car.get("Transmision"), "Descripcion"))
    return named or _TRANSMISSIONS.get(car.get("IdTransmision"))


def is_results_page(text: str) -> bool:
    """Whether the text is an API answer to a results query, even one with no cars."""
    try:
        return isinstance(_answer(text).get("Articulos"), list)
    except ValueError:
        return False


def parse_listing_cards(text: str, base_url: str) -> list[dict[str, Any]]:
    """One card per car in a results answer. A price in another currency than
    CARD_CURRENCY is left out: the car answer gives it with its currency."""
    cards = []
    for car in _answer(text).get("Articulos") or []:
        car_id = _positive_int(car.get("Id"))
        if car_id is None:
            continue
        name = _text(car.get("NombreWeb"))
        brand, model = split_brand_model(name or "")
        price, currency = _price(car)
        cards.append({
            "name": name,
            "brand": brand,
            "model": model,
            "link": _link(car_id),
            "year": _integer(car.get("Año")),
            "km": _integer(car.get("Kms")),
            "transmission": _transmission(car),
            "price": price if currency == CARD_CURRENCY else None,
        })
    return cards


def parse_listing_details(text: str, url: str) -> dict[str, Any]:
    """Fields of one car. An unpublished car is still answered, marked as such."""
    answer = _answer(text)
    if "Auto" not in answer:
        raise ValueError("No car data in the API answer")
    car = answer["Auto"]
    if car is None:
        raise ListingGone("Listing not available (not found)")
    if car.get("Publicado") is False:
        raise ListingGone("Listing not available (not published)")
    car_id = _positive_int(car.get("Id"))
    if car_id is None:
        raise ValueError("No car data in the API answer")

    name = _text(car.get("NombreWeb"))
    title_brand, title_model = split_brand_model(name or "")
    brand = canonical_brand(_named(car.get("Marca"))) or title_brand
    model = canonical_model(brand, _named(car.get("Modelo"))) or title_model
    price, currency = _price(car)
    parts = [
        _display(_named(car.get("TipoAuto"))),
        _display(_named(car.get("Combustible"), "Descripcion")),
        _display(car.get("LeyendaEstado")),
    ]
    return {
        "name": name,
        "brand": brand,
        "model": model,
        "year": _integer(car.get("Año")),
        "km": _integer(car.get("Kms")),
        "price_original": price,
        "currency_original": currency,
        "transmission": _transmission(car),
        "color": _display(car.get("ColorNombre")),
        "characteristics": ", ".join(p for p in parts if p) or None,
        "link": _link(car_id),
    }


def next_page_url(text: str, current_url: str) -> str | None:
    """The results URL of the next page, if the answer says there is one."""
    current = _positive_int(_query(current_url).get("pagina")) or 1
    total = _integer(_answer(text).get("Paginas")) or 1
    if current >= total:
        return None
    parsed = urlparse(current_url)
    return urlunparse(parsed._replace(query=urlencode({"pagina": current + 1})))

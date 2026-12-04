"""Autonorte Pilar (autonortepilar.com.ar) adapter.

The site is a server-rendered TanStack Start app. Both pages embed their data in
the `$_TSR.router=` script, which is what gets read:

- results: /vehiculos, the whole stock (the HTML only renders the first cards)
- car: /vehiculos/<slug>, in `vehiculo:` (null when the car is gone)

That script is a JavaScript literal, not JSON: it is parsed with code, never run.

The stock has motorcycles and no field with the vehicle type, so they are left
out by brand and model name.
"""

import re
from typing import Any

from .catalog import canonical_brand, canonical_model, normalize
from .errors import ListingGone

SITE_ID = "autonorte"
HOSTNAME = "autonortepilar.com.ar"
PATH_PREFIX = "/vehiculos"
START_URL = f"https://{HOSTNAME}{PATH_PREFIX}"
CARD_CURRENCY = "ARS"
DETAILS_CONCURRENCY = 3  # robots.txt asks for no `Crawl-delay`

_AVAILABLE = "disponible"
_CURRENCIES = ("ARS", "USD")
# Brands that only sell motorcycles
_MOTORCYCLE_BRANDS = {"yamaha", "benelli", "gilera", "zanella", "motomel", "corven", "kawasaki", "ktm", "bajaj"}
# Motorcycle models of brands that also sell cars, without spaces
_MOTORCYCLE_MODELS = {"honda": {"cb300f", "cb125f", "vmen"}}

_DATA_SCRIPT = "$_TSR.router="
# The list of the results page and the car of a car page, up to their value
_RESULTS_DATA = re.compile(r"\bl:(?:\$R\[\d+\]=)?(?=\[)")
_CAR_DATA = re.compile(r"\bvehiculo:")
_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")

# The tokens of the literal. `$R[n]=` only names a value for later reuse
_SPACE = re.compile(r"(?:\s|\$R\[\d+\]=)*")
_STRING = re.compile(r'"((?:[^"\\]|\\.)*)"', re.DOTALL)
_NUMBER = re.compile(r"-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?")
_KEY = re.compile(r"[A-Za-z_$][\w$]*")
_ESCAPE = re.compile(r"\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)", re.DOTALL)
_ESCAPED_CHARS = {"n": "\n", "r": "\r", "t": "\t", "b": "\b", "f": "\f", "v": "\v", "0": "\0"}
_CONSTANTS: tuple[tuple[str, Any], ...] = (("null", None), ("void 0", None), ("!0", True), ("!1", False))


def _unescape(body: str) -> str:
    def char(match: re.Match[str]) -> str:
        code = match[1]
        if len(code) > 1:
            return chr(int(code[1:], 16))
        return _ESCAPED_CHARS.get(code, code)

    # An emoji written as two \u escapes is joined back into one character
    return _ESCAPE.sub(char, body).encode("utf-16", "surrogatepass").decode("utf-16", "replace")


def _skip(source: str, pos: int) -> int:
    return _SPACE.match(source, pos).end()


def _parse_value(source: str, pos: int) -> tuple[Any, int]:
    """The value of the literal that starts at `pos`, and where it ends. Raises
    ValueError on anything but plain data."""
    pos = _skip(source, pos)
    opening = source[pos : pos + 1]
    if opening in ("{", "["):
        closing = "}" if opening == "{" else "]"
        entries: list[tuple[str | None, Any]] = []
        pos = _skip(source, pos + 1)
        while not source.startswith(closing, pos):
            key = None
            if opening == "{":
                key, pos = _parse_key(source, pos)
            value, pos = _parse_value(source, pos)
            entries.append((key, value))
            pos = _skip(source, pos)
            if source.startswith(",", pos):
                pos = _skip(source, pos + 1)
            elif not source.startswith(closing, pos):
                raise ValueError(f"Unreadable data: expected ',' or '{closing}' at {pos}")
        return (dict(entries) if opening == "{" else [value for _, value in entries]), pos + 1
    if match := _STRING.match(source, pos):
        return _unescape(match[1]), match.end()
    if match := _NUMBER.match(source, pos):
        text = match[0]
        return (float(text) if any(c in text for c in ".eE") else int(text)), match.end()
    for token, constant in _CONSTANTS:
        if source.startswith(token, pos):
            return constant, pos + len(token)
    raise ValueError(f"Unreadable data: unknown value at {pos}")


def _parse_key(source: str, pos: int) -> tuple[str, int]:
    """An object key and the position after its ':'."""
    if match := _STRING.match(source, pos):
        key = _unescape(match[1])
    elif match := _KEY.match(source, pos) or _NUMBER.match(source, pos):
        key = match[0]
    else:
        raise ValueError(f"Unreadable data: expected a key at {pos}")
    pos = _skip(source, match.end())
    if not source.startswith(":", pos):
        raise ValueError(f"Unreadable data: expected ':' at {pos}")
    return key, pos + 1


def _embedded(html: str, marker: re.Pattern[str]) -> tuple[bool, Any]:
    """Whether the data script has the marker, and the value after it."""
    start = html.find(_DATA_SCRIPT)
    match = marker.search(html, start) if start >= 0 else None
    if match is None:
        return False, None
    return True, _parse_value(html, match.end())[0]


def _text(value: Any) -> str | None:
    return " ".join(value.split()) or None if isinstance(value, str) else None


def _to_int(value: Any) -> int | None:
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _squash(text: str) -> str:
    """Only letters and digits: "Hr-V" and "Hrv" are the same."""
    return re.sub(r"[^a-z0-9]", "", normalize(text))


def _is_offered(car: dict[str, Any]) -> bool:
    """Whether the car is for sale and is not a motorcycle."""
    brand = normalize(_text(car.get("marca")) or "")
    model = _squash(_text(car.get("modelo")) or "")
    return (
        car.get("estado") == _AVAILABLE
        and brand not in _MOTORCYCLE_BRANDS
        and model not in _MOTORCYCLE_MODELS.get(brand, set())
    )


def _link(car: dict[str, Any]) -> str | None:
    """The car page. A slug that is not a plain one is rejected: the link is
    fetched by the backend and shown to the user."""
    slug = car.get("slug")
    if not isinstance(slug, str) or not _SLUG.fullmatch(slug):
        return None
    return f"{START_URL}/{slug}"


def _price(car: dict[str, Any]) -> tuple[int | None, str | None]:
    amount, currency = _to_int(car.get("precio")), car.get("moneda")
    if not amount or amount <= 0 or currency not in _CURRENCIES:
        return None, None
    return amount, currency


def _common_fields(car: dict[str, Any]) -> dict[str, Any]:
    """The fields a card and a car page share."""
    raw_brand, raw_model = _text(car.get("marca")), _text(car.get("modelo"))
    version = _text(car.get("version"))
    brand = canonical_brand(raw_brand)
    # The version usually repeats the model ("Agile 1.4 Ls 5p")
    repeats = bool(raw_model and version and _squash(version).startswith(_squash(raw_model)))
    name = " ".join(p for p in (brand, None if repeats else raw_model, version) if p)
    return {
        "name": name or None,
        "brand": brand,
        "model": canonical_model(brand, raw_model),
        "year": _to_int(car.get("anio")),
        "km": _to_int(car.get("km")),
        "transmission": _text(car.get("caja")),
    }


def parse_listing_cards(html: str, base_url: str) -> list[dict[str, Any]]:
    """One card per car in the results page. A price in another currency than
    CARD_CURRENCY is left out: the car page gives it with its currency."""
    _found, cars = _embedded(html, _RESULTS_DATA)
    cards = []
    for car in cars or []:
        link = _link(car)
        if link is None or not _is_offered(car):
            continue
        price, currency = _price(car)
        cards.append({
            **_common_fields(car),
            "link": link,
            "price": price if currency == CARD_CURRENCY else None,
        })
    return cards


def parse_listing_details(html: str, url: str) -> dict[str, Any]:
    """Fields of one car, from its page. The "similar cars" it also embeds are
    not read."""
    found, car = _embedded(html, _CAR_DATA)
    if not found or not (car is None or isinstance(car, dict)):
        raise ValueError("No car data in the page")
    if car is None or not _is_offered(car):
        raise ListingGone("Listing not available (sold, removed or not a car)")
    price, currency = _price(car)
    parts = [_text(car.get("version")), _text(car.get("combustible"))]
    return {
        **_common_fields(car),
        "price_original": price,
        "currency_original": currency,
        "color": _text(car.get("color")),
        "characteristics": ", ".join(p for p in parts if p) or None,
        "link": _link(car) or url,
    }


def next_page_url(html: str, current_url: str) -> str | None:
    """There is one results page, with the whole stock."""
    return None


def is_results_page(html: str) -> bool:
    """Whether the page embeds a list of cars, even an empty one."""
    found, _cars = _embedded(html, _RESULTS_DATA)
    return found

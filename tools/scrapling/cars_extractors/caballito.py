"""Caballito Automotores (caballitoautomotores.com) adapter.

The site is WordPress with WooCommerce. Its public Store API answers every car
with its attributes (year, brand, model, km, transmission, colour), but the
price fields are 0. The real price is printed in `short_description`, in pesos
("$ 13.900.000") or dollars ("US$ 36.500"), so the price comes from that text.

`fetch` turns a results URL (/usados/) into the GETs that read the whole stock,
page by page (WooCommerce allows 100 products per page), and a product URL
(/producto/<slug>/) into the GET of that one product by slug.
"""

import json
import re
import time
from typing import Any, Callable
from urllib.parse import urlencode, urlparse

from .catalog import canonical_brand, canonical_model, split_brand_model
from .errors import ListingGone
from .http import fetch as http_fetch
from .http import read_body

SITE_ID = "caballito"
# Every car is read from the one API endpoint: a 404 is the API failing
NOT_FOUND_IS_GONE = False
HOSTNAME = "www.caballitoautomotores.com"
PATH_PREFIX = "/usados"
PRODUCT_PATH = "/producto"
EXTRA_PATH_PREFIXES = (PRODUCT_PATH,)
START_URL = f"https://{HOSTNAME}{PATH_PREFIX}/"
CARD_CURRENCY = "ARS"

API_URL = f"https://{HOSTNAME}/wp-json/wc/store/v1/products"
# The fields the adapter reads: the rest of a product is not sent
FIELDS = "id,name,permalink,short_description,attributes"
STOCK_LIMIT = 100  # WooCommerce's maximum per_page
MAX_PAGES = 20  # a guard against an API that keeps answering full pages

# A motorcycle has this attribute; a car never does
MOTORCYCLE_ATTRIBUTE = "Tipo de moto"
_SLUG = re.compile(r"[a-z0-9-]+")
# "US$" is matched before "$" so a dollar price is not read as pesos
_PRICE = re.compile(r"(US\$|\$)\s*([\d.]+)")
_CURRENCIES = {"$": "ARS", "US$": "USD"}

Send = Callable[[str], tuple[int, bytes]]


def _send(url: str) -> tuple[int, bytes]:
    page = http_fetch(url)
    return page.status, page.body


def _get(send: Send, api_url: str, sleep: Callable[[float], None]) -> str:
    """The text of an API answer, retried as `read_body` does."""
    return read_body(lambda: send(api_url), sleep).decode("utf-8")


def _stock(send: Send, sleep: Callable[[float], None]) -> str:
    """Every product of the store, read page by page. A page with fewer than
    STOCK_LIMIT products is the last one: the answer is one JSON array of all."""
    products: list[dict[str, Any]] = []
    for page in range(1, MAX_PAGES + 1):
        query = urlencode({"per_page": STOCK_LIMIT, "page": page, "_fields": FIELDS})
        batch = _products(_get(send, f"{API_URL}?{query}", sleep))
        products.extend(batch)
        if len(batch) < STOCK_LIMIT:
            return json.dumps(products)
    raise RuntimeError(f"More than {MAX_PAGES * STOCK_LIMIT} products in the store")


def fetch(url: str, send: Send = _send, sleep: Callable[[float], None] = time.sleep) -> str:
    """The Store API answer (JSON text) for a results page (the whole stock) or a
    product page URL."""
    path = urlparse(url).path
    if path in (PATH_PREFIX, f"{PATH_PREFIX}/"):
        return _stock(send, sleep)
    if path.startswith(f"{PRODUCT_PATH}/"):
        slug = path[len(PRODUCT_PATH) + 1 :].strip("/")
        if _SLUG.fullmatch(slug):
            return _get(send, f"{API_URL}?{urlencode({'slug': slug, '_fields': FIELDS})}", sleep)
    raise ValueError("Not a Caballito Automotores results or product page")


def _products(text: str) -> list[dict[str, Any]]:
    data = json.loads(text)
    if not isinstance(data, list):
        raise ValueError("Not a Caballito Automotores products answer")
    return [product for product in data if isinstance(product, dict)]


def _text(value: Any) -> str | None:
    return " ".join(value.split()) or None if isinstance(value, str) else None


def _number(value: str | None) -> int | None:
    """The digits of a text, as a number: "118.427 km" gives 118427."""
    digits = re.sub(r"\D", "", value or "")
    return int(digits) if digits else None


def _attributes(product: dict[str, Any]) -> dict[str, str]:
    """The first value of each attribute, by its name ("Marca": "Honda")."""
    values: dict[str, str] = {}
    for attribute in product.get("attributes") or []:
        if not isinstance(attribute, dict):
            continue
        name = _text(attribute.get("name"))
        terms = attribute.get("terms") or []
        term = _text(terms[0].get("name")) if terms and isinstance(terms[0], dict) else None
        if name and term:
            values[name] = term
    return values


def _price(product: dict[str, Any]) -> tuple[int | None, str | None]:
    """The price written in short_description, with its currency."""
    text = _text(re.sub(r"<[^>]+>", " ", product.get("short_description") or "")) or ""
    match = _PRICE.search(text)
    if match is None:
        return None, None
    amount = _number(match.group(2))
    return (amount, _CURRENCIES[match.group(1)]) if amount else (None, None)


def _car(product: dict[str, Any]) -> dict[str, Any]:
    """The fields of one car, as a details listing has them."""
    attributes = _attributes(product)
    name = _text(product.get("name"))
    title_brand, title_model = split_brand_model(name or "")
    brand = canonical_brand(attributes.get("Marca")) or title_brand
    model = canonical_model(brand, attributes.get("Modelo")) or title_model
    price, currency = _price(product)
    characteristics = ", ".join(p for p in (attributes.get("Tipo"), attributes.get("Combustible")) if p)
    return {
        "name": name,
        "brand": brand,
        "model": model,
        "year": _number(attributes.get("Año")),
        "km": _number(attributes.get("Kilómetros")),
        "price_original": price,
        "currency_original": currency,
        "transmission": attributes.get("Transmisión"),
        "color": attributes.get("Color"),
        "characteristics": characteristics or None,
        "link": _text(product.get("permalink")) or "",
    }


def is_results_page(text: str) -> bool:
    """Whether the text is a Store API answer, even one with no products."""
    try:
        _products(text)
    except ValueError:
        return False
    return True


def parse_listing_cards(text: str, base_url: str) -> list[dict[str, Any]]:
    """One card per car. A price in another currency than CARD_CURRENCY is left
    out: the car page gives it with its currency. Motorcycles are not cars."""
    cards = []
    for product in _products(text):
        if MOTORCYCLE_ATTRIBUTE in _attributes(product):
            continue
        car = _car(product)
        cards.append({
            "name": car["name"],
            "brand": car["brand"],
            "model": car["model"],
            "link": car["link"],
            "year": car["year"],
            "km": car["km"],
            "transmission": car["transmission"],
            "price": car["price_original"] if car["currency_original"] == CARD_CURRENCY else None,
        })
    return cards


def parse_listing_details(text: str, url: str) -> dict[str, Any]:
    """Fields of one car. A slug the store does not list any more gives no product."""
    products = _products(text)
    if not products:
        raise ListingGone("Listing not available (not found)")
    product = products[0]
    if MOTORCYCLE_ATTRIBUTE in _attributes(product):
        raise ListingGone("Not a car: a motorcycle")
    car = _car(product)
    if not car["link"]:
        raise ValueError("No car data in the API answer")
    return {key: car[key] for key in (
        "name", "brand", "model", "year", "km", "price_original", "currency_original",
        "transmission", "color", "characteristics", "link",
    )}


def next_page_url(text: str, current_url: str) -> None:
    """fetch reads the whole stock, so there is no next page to follow."""
    return None

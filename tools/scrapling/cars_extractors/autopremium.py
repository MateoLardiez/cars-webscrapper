"""Autopremium (autopremium.com.ar) adapter, used cars only.

The site is PHP and renders its pages on the server, so a plain GET is enough:

- results: /vehiculos.php, 30 cards per page (`article.card`). The next page is
  `?_pagi_pg=N`, and the first page after the last one has no cards.
- car: /Ficha/MLA<id>/<slug>, its characteristics are "Label: value" lines.

The results page has no filters, so `fetch` reads every page of the stock and
joins them: there is no next page to follow. Links on the site are relative, so
they resolve to the bare host, which is the one the adapter accepts.
"""

import time
from typing import Any, Callable
from urllib.parse import urljoin, urlparse

from scrapling.parser import Selector

from .catalog import canonical_brand, canonical_model, split_brand_model
from .errors import ListingGone
from .http import fetch as http_fetch
from .http import read_body
from .numbers import parse_es_ar_number

SITE_ID = "autopremium"
HOSTNAME = "autopremium.com.ar"
PATH_PREFIX = "/vehiculos.php"
CAR_PATH_PREFIX = "/Ficha"
EXTRA_PATH_PREFIXES = (CAR_PATH_PREFIX,)
START_URL = f"https://{HOSTNAME}{PATH_PREFIX}"
CARD_CURRENCY = "USD"
DETAILS_CONCURRENCY = 3  # robots.txt asks for no `Crawl-delay`
# A guard against a site that never answers an empty page. Not the search limit:
# site_info reads MAX_PAGES for that
MAX_STOCK_PAGES = 20

# The site lists motorcycles too: their page has "Tipo de moto" instead of a
# vehicle type, and only this vehicle type is a car
CAR_VEHICLE_TYPE = "Autos y camionetas"
_CURRENCIES = {"USD": "USD", "$": "ARS"}
Get = Callable[[str], str]


def _send(url: str) -> tuple[int, bytes]:
    page = http_fetch(url)
    return page.status, page.body


def _get(
    url: str,
    send: Callable[[str], tuple[int, bytes]] = _send,
    sleep: Callable[[float], None] = time.sleep,
) -> str:
    """The HTML of a page, retried as `read_body` does."""
    return read_body(lambda: send(url), sleep).decode("utf-8")


def _page_url(number: int) -> str:
    return START_URL if number == 1 else f"{START_URL}?_pagi_pg={number}"


def _stock(get: Get) -> str:
    """One HTML document with the cards of every results page. lxml stops at the
    first `</html>` of a joined string, so each page's cards are copied in.

    The first page must have cards: without them the page is not the results
    list (or the site changed), and that is an error, not an empty stock."""
    first = get(_page_url(1))
    if not _cards(first):
        raise ValueError("No listing cards found on the first results page")
    pages = [first]
    for number in range(2, MAX_STOCK_PAGES + 1):
        html = get(_page_url(number))
        if not _cards(html):
            break
        pages.append(html)
    else:
        raise RuntimeError(f"More than {MAX_STOCK_PAGES} pages of cars")
    cards = "".join(card.html_content for html in pages for card in _cards(html))
    return f"<html><body>{cards}</body></html>"


def fetch(url: str, get: Get = _get) -> str:
    """The HTML of the whole stock (a results URL) or of one car page."""
    path = urlparse(url).path
    if path == PATH_PREFIX:
        return _stock(get)
    if path.startswith(CAR_PATH_PREFIX + "/"):
        return get(url)
    raise ValueError("Not an Autopremium results or car page")


def _text(nodes: Any) -> str:
    """The text of the first node, with single spaces. Empty without nodes."""
    return " ".join(str(nodes[0].get_all_text()).split()) if nodes else ""


def _to_int(value: str | None) -> int | None:
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _price(text: str) -> tuple[int | float | None, str | None]:
    """The price as the site shows it: "USD 49.900"."""
    currency = next((code for prefix, code in _CURRENCIES.items() if text.startswith(prefix)), None)
    amount = parse_es_ar_number(text)
    return (amount, currency) if amount and currency else (None, None)


def _cards(html: str) -> list[Any]:
    return Selector(html).css("article.card")


def _car_link(href: str, base_url: str) -> str | None:
    """The https URL of a car page, on the host the adapter accepts. Any other
    link is left out: it would be fetched by the backend or shown to the user."""
    parsed = urlparse(urljoin(base_url, href))
    if parsed.netloc == f"www.{HOSTNAME}":
        parsed = parsed._replace(netloc=HOSTNAME)
    if parsed.scheme != "https" or parsed.netloc != HOSTNAME or not parsed.path.startswith(CAR_PATH_PREFIX + "/"):
        return None
    return parsed.geturl()


def parse_listing_cards(html: str, base_url: str) -> list[dict[str, Any]]:
    """One card per car. Motorcycles are not told apart on the card: their car
    page is refused when its details are read."""
    cards: list[dict[str, Any]] = []
    seen: set[str] = set()
    for article in _cards(html):
        anchors = article.css("a")
        link = _car_link(anchors[0].attrib.get("href", ""), base_url) if anchors else None
        if link is None or link in seen:
            continue
        seen.add(link)
        name = _text(article.css(".card-body > p a"))
        # "2023 | 4000 km"
        rows = [" ".join(str(p.get_all_text()).split()) for p in article.css(".card-body > p")]
        year, _, km = next((row for row in rows if "|" in row), "").partition("|")
        brand, model = split_brand_model(name)
        price, _currency = _price(_text(article.css(".precio_vehiculo")))
        cards.append({
            "name": name or None,
            "brand": brand,
            "model": model,
            "link": link,
            "year": _to_int(year),
            "km": parse_es_ar_number(km),
            "transmission": None,
            "price": price,
        })
    return cards


def _fields(page: Selector) -> dict[str, str]:
    """The characteristics of a car page, by label: "Marca: Alfa Romeo"."""
    fields: dict[str, str] = {}
    for item in page.css("#collapseTwo .col-md-6"):
        label, separator, value = " ".join(str(item.get_all_text()).split()).partition(": ")
        if separator:
            fields[label] = value
    return fields


def parse_listing_details(html: str, url: str) -> dict[str, Any]:
    """Fields of one car, from its own page."""
    page = Selector(html)
    fields = _fields(page)
    vehicle_type = fields.get("Tipo de vehículo")
    if "Tipo de moto" in fields:
        raise ListingGone("Not a car: a motorcycle")
    if vehicle_type is None:
        raise ValueError("No vehicle type on the car page")
    if vehicle_type != CAR_VEHICLE_TYPE:
        raise ListingGone(f"Not a car: {vehicle_type}")
    name = _text(page.css("title")).removeprefix("Autopremium - ") or None
    title_brand, title_model = split_brand_model(name or "")
    brand = canonical_brand(fields.get("Marca")) or title_brand
    model = canonical_model(brand, fields["Modelo"]) if "Modelo" in fields else title_model
    price, currency = _price(_text(page.css("h2.text-primary")))
    characteristics = ", ".join(v for v in (fields.get("Tipo de carrocería"), fields.get("Tipo de combustible")) if v)
    return {
        "name": name,
        "brand": brand,
        "model": model,
        "year": _to_int(fields.get("Año")),
        "km": parse_es_ar_number(fields.get("Kilómetros")),
        "price_original": price,
        "currency_original": currency,
        "transmission": fields.get("Transmisión"),
        "color": fields.get("Color"),
        "characteristics": characteristics or None,
        "link": url,
    }


def next_page_url(html: str, current_url: str) -> None:
    """fetch reads the whole stock, so there is no next page to follow."""
    return None

"""Giro Automotor (giroautomotor.com) adapter.

The home page reads its cars from /api.php, which robots.txt disallows (as well
as /fotos/). Everything here comes from allowed pages rendered on the server:

- /sitemap.xml: the brands with stock (/marca/<brand>)
- results: one page per brand, /marca/<brand>. The pages by type (/tipo/<type>)
  are not used: a car without a body type is in none of them
- car: /auto/<slug>, read from its schema.org/Car JSON-LD

Pages are only read with plain HTTP, never in a browser: a browser would also
request the photos and the API. Brand pages show no transmission, so a card has
none and the car page gives it.
"""

import json
import re
import time
from typing import Any, Callable
from urllib.parse import parse_qs, urlencode, urljoin, urlparse, urlunparse

from scrapling.parser import Selector

from .catalog import canonical_brand, canonical_model, normalize, split_brand_model
from .http import fetch as http_fetch
from .http import read_body
from .errors import ListingGone
from .numbers import parse_es_ar_number, parse_machine_number
from .urls import is_https_on

SITE_ID = "giroautomotor"
HOSTNAME = "www.giroautomotor.com"
BASE_URL = f"https://{HOSTNAME}"
SITEMAP_PATH = "/sitemap.xml"
PATH_PREFIX = "/marca"
CAR_PREFIX = "/auto"
EXTRA_PATH_PREFIXES = (CAR_PREFIX, SITEMAP_PATH)
START_URL = f"{BASE_URL}{SITEMAP_PATH}"
CARD_CURRENCY = "ARS"
DETAILS_CONCURRENCY = 3  # robots.txt asks for no `Crawl-delay`

_SLUG = r"[a-z0-9]+(?:-[a-z0-9]+)*"
_BRAND_PATH = re.compile(rf"{PATH_PREFIX}/({_SLUG})")
_CAR_PATH = re.compile(rf"{CAR_PREFIX}/{_SLUG}")
_SITEMAP_BRAND = re.compile(rf"<loc>\s*{re.escape(BASE_URL)}{PATH_PREFIX}/({_SLUG})\s*</loc>")
# A price in pesos ("$") or dollars ("U$D"): any other symbol is another currency
_CARD_PRICE = re.compile(r"(?:U\$D|\$)\s*(\d[\d.]*)")
_AUTOMATIC = re.compile(r"\b(?:\d?at|a/t|cvt|dsg|tiptronic|automatic[oa])\b")
_MANUAL = re.compile(r"\b(?:\d?mt|m/t|manual)\b")

Send = Callable[[str], tuple[int, bytes]]


def _send(url: str) -> tuple[int, bytes]:
    page = http_fetch(url)
    return page.status, page.body


def fetch(url: str, send: Send = _send, sleep: Callable[[float], None] = time.sleep) -> str:
    """The body of the sitemap, a brand page or a car page, retried as
    `read_body` does."""
    path = urlparse(url).path
    # The whole path must match: "/auto/../api.php" would be requested as the API
    if not (path == SITEMAP_PATH or _BRAND_PATH.fullmatch(path) or _CAR_PATH.fullmatch(path)):
        raise ValueError("Not a Giro Automotor page the site allows to read")
    return read_body(lambda: send(url), sleep).decode("utf-8")


def _text(value: Any) -> str | None:
    return " ".join(value.split()) or None if isinstance(value, str) else None


def _node_text(nodes: Any) -> str | None:
    """The text of the first node, with single spaces. None without nodes."""
    return _text(str(nodes[0].get_all_text())) if nodes else None


def _integer(value: Any) -> int | None:
    if isinstance(value, str):
        value = parse_es_ar_number(value)
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _structured_integer(value: Any) -> int | None:
    """A number from the JSON-LD of a car page, where the dot is the decimal point."""
    number = parse_machine_number(value)
    return int(number) if number is not None else None


def parse_listing_cards(html: str, base_url: str) -> list[dict[str, Any]]:
    """One card per car of a brand page. The sitemap has none. The price is in
    pesos or dollars: the caller tells them apart by the amount."""
    # The sitemap is XML, which the HTML parser rejects
    if urlparse(base_url).path == SITEMAP_PATH:
        return []
    cards = []
    for anchor in Selector(html).css(".grid-autos a.auto-card"):
        href = anchor.attrib.get("href", "")
        if not _CAR_PATH.fullmatch(href) or anchor.css(".badge.vendido"):
            continue
        title = _node_text(anchor.css("h3")) or ""
        brand, model = split_brand_model(title)
        name = " ".join(p for p in (title, _node_text(anchor.css(".version"))) if p)
        tags = [_text(str(tag.get_all_text())) or "" for tag in anchor.css(".tag")]
        price = _CARD_PRICE.fullmatch(_node_text(anchor.css(".precio")) or "")
        cards.append({
            "name": name or None,
            "brand": brand,
            "model": model,
            "link": urljoin(BASE_URL, href),
            "year": _integer(_node_text(anchor.css(".anio"))),
            "km": next((_integer(t) for t in tags if t.endswith(" km")), None),
            "transmission": None,
            "price": _integer(price[1]) if price else None,
        })
    return cards


def _structured_car(page: Selector) -> dict[str, Any]:
    for script in page.css('script[type="application/ld+json"]'):
        data = json.loads(str(script.text))
        if isinstance(data, dict) and data.get("@type") == "Car":
            return data
    raise ValueError("No car data in the page")


def _transmission(version: str) -> str | None:
    """For a car whose transmission the site left empty: its version may name it."""
    text = normalize(version)
    if _AUTOMATIC.search(text):
        return "Automática"
    return "Manual" if _MANUAL.search(text) else None


def parse_listing_details(html: str, url: str) -> dict[str, Any]:
    """Fields of one car, from its page. A sold car is still served, marked as
    sold out. A reserved one is still for sale: it is returned and says so."""
    page = Selector(html)
    car = _structured_car(page)
    offer = car.get("offers") or {}
    if not str(offer.get("availability", "")).endswith("/InStock"):
        raise ListingGone("Listing not available (sold)")

    raw_brand = _text((car.get("brand") or {}).get("name")) or ""
    raw_model = _text(car.get("model")) or ""
    year = _structured_integer(car.get("vehicleModelDate"))
    # "Ford FIESTA KD SE 1.6 16V 2015": the year has its own field
    name = (_text(car.get("name")) or f"{raw_brand} {raw_model}").removesuffix(f" {year}")
    version = name.removeprefix(f"{raw_brand} {raw_model}").strip()
    brand = canonical_brand(raw_brand)

    amount, currency = _structured_integer(offer.get("price")), _text(offer.get("priceCurrency"))
    if not amount or amount <= 0 or not currency:
        amount, currency = None, None
    reserved = "Reservado" if page.css(".big-badge.reservado") else None
    parts = [version, _text(car.get("fuelType")), reserved]
    link = str(offer.get("url", ""))
    return {
        "name": name.strip() or None,
        "brand": brand,
        "model": canonical_model(brand, raw_model),
        "year": year,
        "km": _structured_integer((car.get("mileageFromOdometer") or {}).get("value")),
        "price_original": amount,
        "currency_original": currency,
        "transmission": _text(car.get("vehicleTransmission")) or _transmission(version),
        "color": _text(car.get("color")),
        "characteristics": ", ".join(p for p in parts if p) or None,
        # An old slug redirects to the current one: the link must match the data
        "link": link if is_https_on(link, HOSTNAME) and _CAR_PATH.fullmatch(urlparse(link).path) else url,
    }


def _brands(html: str, current_url: str) -> list[str]:
    """The brands the page names: the sitemap lists all, a brand page the others."""
    if urlparse(current_url).path == SITEMAP_PATH:
        return _SITEMAP_BRAND.findall(html)
    links = (a.attrib.get("href", "") for a in Selector(html).css("a.marca-chip"))
    return [m[1] for m in map(_BRAND_PATH.fullmatch, links) if m]


def filtered_url(url: str, filters: dict[str, Any]) -> str:
    """With a brand, the URL carries `?brand=`: `next_page_url` then reads only that
    brand. The site ignores the query, so the brand page itself is the same."""
    brand = filters.get("brand")
    if not brand:
        return url
    return urlunparse(urlparse(url)._replace(query=urlencode({"brand": brand})))


def _same_brand(slug: str, brand: str) -> bool:
    """Whether a sitemap slug is the filter's brand. The slug is read as a name, so
    "volkswagen" matches "Volkswagen" and the slug never has to equal the catalog name."""
    return normalize(canonical_brand(slug.replace("-", " ")) or "") == normalize(canonical_brand(brand) or "")


def next_page_url(html: str, current_url: str) -> str | None:
    """The brand pages are read in alphabetical order, starting from the sitemap.
    With a brand, the sitemap leads to that brand's page alone, and that page is the last."""
    parsed = urlparse(current_url)
    current = _BRAND_PATH.fullmatch(parsed.path)
    brand = parse_qs(parsed.query).get("brand", [""])[0]
    if brand:
        if current:
            return None
        slug = next((b for b in _brands(html, current_url) if _same_brand(b, brand)), None)
        return f"{BASE_URL}{PATH_PREFIX}/{slug}?{urlencode({'brand': brand})}" if slug else None
    following = [b for b in _brands(html, current_url) if current is None or b > current[1]]
    return f"{BASE_URL}{PATH_PREFIX}/{min(following)}" if following else None


def is_results_page(html: str) -> bool:
    """Whether the text is the sitemap with brands, or a brand page (even an empty one)."""
    if _SITEMAP_BRAND.search(html):
        return True
    return bool(Selector(html).css(".grid-autos, .sin-stock"))

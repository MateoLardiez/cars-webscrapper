"""Kavak Argentina adapter.

Detail: reads the schema.org `Car` node from the page's JSON-LD (stable, no CSS).
Grid: reads result cards by their `data-testid` (class names are hashed).
Nothing is ever read from the URL slug, except the link itself.
The car id (`?id=`) is what identifies a car: the slug alone can open another one.
"""

import json
from typing import Any
from urllib.parse import parse_qs, urlencode, urljoin, urlparse, urlunparse

from scrapling.parser import Selector

from .catalog import canonical_brand, canonical_model, normalize, slugify, split_brand_model
from .errors import ListingGone
from .numbers import parse_es_ar_number, parse_machine_number, to_int
from .urls import is_https_on

SITE_ID = "kavak"
HOSTNAME = "www.kavak.com"
PATH_PREFIX = "/ar"
START_URL = f"https://{HOSTNAME}{PATH_PREFIX}/usados"  # where a search over the whole site starts
CARD_CURRENCY = "ARS"  # result cards show the price without currency; Kavak AR lists in pesos

# robots.txt asks for `Crawl-delay: 20`: the service spaces every request by it
CRAWL_DELAY_SECONDS = 20.0
# A results page has 30 cars and each one is a request: a page takes about 11
# minutes to read, so a search is cut here and reported as partial
MAX_PAGES = 2
# Cars per CLI call. One call has a timeout, and each request may also wait for
# the turns of the other searches running at once
DETAILS_BATCH = 1


def _car_node(page: Selector) -> dict[str, Any] | None:
    for script in page.css('script[type="application/ld+json"]'):
        try:
            data = json.loads(script.text)
        except json.JSONDecodeError:
            continue
        nodes = data.get("@graph", [data]) if isinstance(data, dict) else data
        for node in nodes:
            if isinstance(node, dict) and node.get("@type") == "Car":
                return node
    return None


# A reserved car keeps its price in the page data, but the page hides it and the
# car cannot be bought: it is not a listing to save.
_RESERVED_NOTICE = "Este auto está reservado"
_RESERVED_BADGE = "Reservado"


def _with_id(link: str, car_id: str | None) -> str:
    """Kavak's /venta/<slug> page does not identify one car: many cars share a
    slug and the server answers with another one. `?id=<car id>` selects the
    right car (and a person who opens the link sees it)."""
    if not car_id:
        return link
    parsed = urlparse(link)
    query = parse_qs(parsed.query)
    query["id"] = [car_id]
    return urlunparse(parsed._replace(query=urlencode(query, doseq=True)))


def _id_from_url(url: str) -> str | None:
    ids = parse_qs(urlparse(url).query).get("id")
    return ids[0] if ids else None


def _is_site_link(link: str) -> bool:
    """Whether a link read from a page stays in Kavak Argentina. Any other one
    would be fetched by the backend or shown to the user."""
    return is_https_on(link, HOSTNAME) and urlparse(link).path.startswith(PATH_PREFIX + "/")


def _card_link(base_url: str, href: str) -> str | None:
    """The absolute link of a card, if it is one of the site."""
    try:
        link = urljoin(base_url, href)
    except ValueError:  # an href that is not a URL
        return None
    return link if href and _is_site_link(link) else None


def _brand(car: dict[str, Any]) -> str | None:
    """The page has no brand field: it is the first keyword ("Ford,Ka,2018,...")."""
    keywords = str(car.get("keywords") or "").split(",")
    if keywords[0].strip():
        return canonical_brand(keywords[0])
    return split_brand_model(car.get("name") or "")[0]


# Kavak shows two prices: the cash one ("Precio contado") and a lower one that
# needs financing part of it. The cash one is what is saved, and what Kavak's own
# price filter uses. The JSON-LD `offers.price` is the financed one, and the big
# amount of a card can be too.
_DETAIL_CASH_PRICE_SELECTOR = (
    '[class*="up-front-payment_upFrontPayment__amount__"] [class*="amount_uki-amount__large__price__"]'
)
# Some cards have the cash price apart. A card with a single amount may be showing
# either price, and its HTML does not tell which
_CARD_CASH_PRICE_SELECTOR = '[class*="card-product_cardProduct__price__"]'
_CARD_AMOUNT_SELECTOR = '[class*="amount_uki-amount__large__price"]'


def _price(node: Selector, selector: str) -> int | float | None:
    found = node.css(selector)
    return parse_es_ar_number(found[0].get_all_text()) if found else None


def parse_listing_details(html: str, url: str) -> dict[str, Any]:
    """Fields of one listing, from the page content only. Missing fields are None,
    except the price: without the cash one the page is not read."""
    if _RESERVED_NOTICE in html:
        raise ListingGone("Listing not available (reserved)")
    page = Selector(html)
    car = _car_node(page)
    if car is None:
        raise ValueError("No Car data found in the page")
    offers = car.get("offers") or {}
    # Kavak answers 200 with an empty Car node for listings that no longer exist
    if not offers.get("price") and not car.get("vehicleModelDate") and not car.get("mileageFromOdometer"):
        raise ListingGone("Listing not available (page has no year, km or price)")
    odometer = car.get("mileageFromOdometer") or {}
    engine = car.get("vehicleEngine") or {}
    parts = [
        car.get("bodyType"),
        engine.get("fuelType"),
        car.get("vehicleConfiguration"),
        engine.get("name"),
    ]
    cash_price = _price(page, _DETAIL_CASH_PRICE_SELECTOR)
    if cash_price is None:
        raise ValueError("No cash price found in the page")
    brand = _brand(car)
    link = str(car.get("url") or "")
    km = parse_machine_number(odometer.get("value"))
    return {
        "name": car.get("name"),
        "brand": brand,
        "model": canonical_model(brand, car.get("model")),
        "year": to_int(car.get("vehicleModelDate")),
        "km": int(km) if km is not None else None,
        "price_original": cash_price,
        "currency_original": offers.get("priceCurrency"),
        "transmission": car.get("vehicleTransmission"),
        "color": car.get("color"),
        "characteristics": ", ".join(p for p in parts if p) or None,
        "link": _with_id(link if _is_site_link(link) else url, _id_from_url(url)),
    }


def results_url(url: str) -> str:
    """The home page has no cards: use the general results page instead."""
    parsed = urlparse(url)
    if parsed.path.rstrip("/") == PATH_PREFIX:
        return urlunparse(parsed._replace(path=f"{PATH_PREFIX}/usados", query="", fragment=""))
    return url


# Search filters that Kavak takes under the same name as a query parameter
_FILTER_PARAMS = ("min_km", "max_km", "min_price", "max_price", "transmission")
_TRANSMISSION_VALUES = {"manual": "manual", "automatic": "automatico"}

# What Kavak takes in `model` when it is not just the catalog name: the variants
# it lists apart are asked for together, comma separated. None: Kavak ignores the
# value of one of its variants ("onix_+"), so the whole brand is read
_MODEL_VALUES: dict[tuple[str, str], str | None] = {
    ("Chevrolet", "Cruze"): "cruze,cruze_ii",
    ("Chevrolet", "Joy"): "joy,joy_plus",
    ("Chevrolet", "Onix"): None,
    ("Ford", "Fiesta"): "fiesta,fiesta_kinetic_design",
    ("Ford", "Focus"): "focus,focus_ii,focus_iii",
    ("Nissan", "Kicks"): "kicks,kicks_play",
    ("Renault", "Oroch"): "duster_oroch",
    ("Renault", "Sandero"): "sandero,sandero_stepway",
    ("Volkswagen", "Fox"): "fox,crossfox",
    ("Volkswagen", "Gol"): "gol,gol_trend",
    ("Volkswagen", "Golf"): "golf,golf_variant",
    ("Volkswagen", "Suran"): "suran,suran_cross",
    ("Volkswagen", "Tiguan"): "tiguan,tiguan_allspace",
}


def _model_value(brand: str, model: str) -> str | None:
    """Kavak writes spaces as "_" and ignores a value it does not know."""
    return _MODEL_VALUES.get((brand, model), normalize(model).replace(" ", "_"))


def filtered_url(url: str, filters: dict[str, Any]) -> str:
    """Add the search filters to a results URL so Kavak returns only matching
    cards. Prices are in CARD_CURRENCY. A parameter already in the URL is kept.

    Brand and model go in the `maker` and `model` parameters of the general
    results page (a path like /usados/ford/ka is ignored by Kavak). A model
    without a brand is ignored."""
    parsed = urlparse(url)
    query = parse_qs(parsed.query)
    values: dict[str, Any] = {name: filters.get(name) for name in _FILTER_PARAMS}
    if filters.get("transmission") is not None:
        values["transmission"] = _TRANSMISSION_VALUES.get(filters["transmission"])
    if filters.get("brand"):
        # Kavak's maker values join the words of a brand with "_" (its filter has "mercedes_benz")
        values["maker"] = slugify(filters["brand"]).replace("-", "_")
        if filters.get("model"):
            values["model"] = _model_value(filters["brand"], filters["model"])
    for param, value in values.items():
        if value is not None and param not in query:
            query[param] = [str(value)]
    return urlunparse(parsed._replace(query=urlencode(query, doseq=True)))


_CARD_SELECTOR = 'a[data-testid^="card-product-"]'
# The block Kavak shows instead of the cards when a search has no results (CSS
# module class names: only the prefix is stable)
_NO_RESULTS_SELECTOR = '[class*="results-area_resultsSection"] [class*="empty-state_empty-state__"]'


def is_results_page(html: str) -> bool:
    """Whether the page is a results page, even one with no cars to list: the
    "no results" block, or cards that are all reserved. Cards that all link
    outside the site do not count: that is a page the adapter cannot read."""
    page = Selector(html)
    if page.css(_NO_RESULTS_SELECTOR):
        return True
    return any(_card_link(START_URL, a.attrib.get("href", "")) for a in page.css(_CARD_SELECTOR))


def parse_listing_cards(html: str, base_url: str) -> list[dict[str, Any]]:
    """Summary of each card in a results page (year, km, transmission, price).
    Reserved cars and links outside the site are left out."""
    page = Selector(html)
    cards: list[dict[str, Any]] = []
    seen: set[str] = set()
    for anchor in page.css(_CARD_SELECTOR):
        link = _card_link(base_url, anchor.attrib.get("href", ""))
        if link is None or _RESERVED_BADGE in anchor.get_all_text():
            continue
        # data-testid="card-product-<car id>"
        car_id = anchor.attrib.get("data-testid", "").removeprefix("card-product-") or None
        link = _with_id(link, car_id)
        if link in seen:
            continue
        seen.add(link)
        title = anchor.css("h3")
        subtitle = anchor.css("p")
        cash_price = _price(anchor, _CARD_CASH_PRICE_SELECTOR)
        # Subtitle: "2019 • 75.368 km • 2.0 TITANIUM • Manual"
        fields = [f.strip() for f in (subtitle[0].get_all_text() if subtitle else "").split("•")]
        name = title[0].get_all_text().replace(" • ", " ") if title else None
        brand, model = split_brand_model(name or "")
        cards.append(
            {
                "name": name,
                "brand": brand,
                "model": model,
                "link": link,
                "year": to_int(fields[0]) if fields else None,
                "km": parse_es_ar_number(fields[1]) if len(fields) > 1 and "km" in fields[1] else None,
                "transmission": fields[-1] if len(fields) > 3 else None,
                "price": cash_price if cash_price is not None else _price(anchor, _CARD_AMOUNT_SELECTOR),
                # A single amount may be the financed one: the cash price is that or more
                "price_is_from": cash_price is None,
            }
        )
    return cards


def next_page_url(html: str, current_url: str) -> str | None:
    """URL of the next results page, if the pagination links to it."""
    parsed = urlparse(current_url)
    query = parse_qs(parsed.query)
    current = to_int(query.get("page", ["0"])[0]) or 0
    for anchor in Selector(html).css("a[href]"):
        href_query = parse_qs(urlparse(anchor.attrib["href"]).query)
        if href_query.get("page") == [str(current + 1)]:
            query["page"] = [str(current + 1)]
            return urlunparse(parsed._replace(query=urlencode(query, doseq=True)))
    return None

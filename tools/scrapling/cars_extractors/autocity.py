"""Autocity (autocity.com.ar) adapter, used cars only.

The site is WordPress/WooCommerce and renders both pages on the server:

- results: /catalogo/usados/[m-<brand>/[m-<model>/]][page/N/], cards are `a[data-id]`
- car: /catalogo/usados/m-<brand>/m-<model>/<version>/, data in `main[data-brand]`

Cards and car pages are read by structure, data attributes and the theme's own
class names, never by Elementor's generated ones. The car page slug identifies a
car (WordPress adds "-2", "-3" to repeated ones), so the link needs no id.

Brand and model filters go in the path, km and transmission in the query. The
site also takes a price range, which is not sent: it converts dollar prices at
its own rate and could hide a car the search filter would accept.
"""

import re
import time
from typing import Any, Callable
from urllib.parse import parse_qs, urlencode, urljoin, urlparse, urlunparse

from scrapling.fetchers import Fetcher
from scrapling.parser import Selector

from .catalog import canonical_brand, canonical_model, model_from_slug, slugify, split_brand_model
from .numbers import parse_es_ar_number

SITE_ID = "autocity"
HOSTNAME = "autocity.com.ar"
PATH_PREFIX = "/catalogo/usados"
START_URL = f"https://{HOSTNAME}{PATH_PREFIX}/"
CARD_CURRENCY = "ARS"
DETAILS_CONCURRENCY = 3  # robots.txt asks for no `Crawl-delay`
RETRY_DELAY_SECONDS = 2.0

# A results page: up to a brand and a model term, then the page number
_RESULTS_PATH = re.compile(rf"^{PATH_PREFIX}(?P<terms>(?:/m-[^/]+){{0,2}})(?:/page/(?P<page>\d+))?/?$")

# Catalog models whose slug on the site is not the slugified name
_MODEL_SLUGS = {
    ("Chevrolet", "S10"): "s-10",
    ("Ford", "Bronco Sport"): "bronco",
    ("Ford", "EcoSport"): "eco-sport",
    ("Honda", "CR-V"): "crv",
    ("Nissan", "X-Trail"): "xtrail",
    ("Toyota", "C-HR"): "ch-r",
}

# Catalog brands whose slug on the site is not the slugified name
_BRAND_SLUGS = {"DS": "ds-automobiles"}

_TRANSMISSION_VALUES = {"manual": "manual", "automatic": "automático"}
# The site only takes closed km ranges
_MAX_KM = 9_999_999

Send = Callable[[str], tuple[int, bytes | str]]
Get = Callable[[str], str]


def _send(url: str) -> tuple[int, bytes | str]:
    # The site rejects the TLS handshake of a client that does not look like a browser
    page = Fetcher.get(url, impersonate="chrome", stealthy_headers=True)
    return page.status, page.body


def _get(url: str, send: Send = _send, sleep: Callable[[float], None] = time.sleep) -> str:
    """The HTML of a page. A network error, 429 or 5xx is retried once."""
    try:
        status, body = send(url)
    except Exception:
        status, body = 0, b""
    if status == 0 or status == 429 or status >= 500:
        sleep(RETRY_DELAY_SECONDS)
        status, body = send(url)  # a second failure raises to the caller
    if status != 200:
        raise RuntimeError(f"HTTP {status}")
    return body.decode("utf-8") if isinstance(body, bytes) else str(body)


def _results_url(parsed: Any, terms: list[str], page: int) -> str:
    segments = [PATH_PREFIX, *terms]
    if page > 1:
        segments += ["page", str(page)]
    return urlunparse(parsed._replace(path="/".join(segments) + "/"))


def _catalog_model(brand: str, model: str) -> str:
    """The catalog model of a pair of path terms ("m-renault", "m-stepway"). A
    slug of no catalog model is only equal to itself."""
    name = canonical_brand(brand.removeprefix("m-").replace("-", " "))
    slug = model.removeprefix("m-")
    return model_from_slug(name, slug) or slug


def _model_page_is_enough(brand_html: str, brand: str, model: str) -> bool:
    """Whether the model page has every car the search counts as the model.

    The site lists some versions in other paths, with a longer name ("Gol Trend"
    is a "Gol") or another one ("Stepway" is a "Sandero"). Only the brand page
    says which models it has."""
    listed = {
        node.attrib.get("data-slug", "")
        for node in Selector(brand_html).css("[data-parentitemslug]")
        if node.attrib.get("data-parentitemslug") == brand
    }
    wanted = _catalog_model(brand, model)
    return model in listed and not any(
        _catalog_model(brand, slug) == wanted for slug in listed - {model}
    )


def fetch(url: str, get: Get = _get) -> str:
    """The HTML of a car page or a results page.

    A model page that could miss cars of the model is replaced by the brand
    page. This is decided once, on the first page: `next_page_url` then stays on
    the path that answered. The site answers 404 for a brand or model it has no
    cars of, so a results page falls back to the brand and to the whole catalog.
    The search still checks brand and model of every car."""
    parsed = urlparse(url)
    match = _RESULTS_PATH.match(parsed.path)
    if match is None:
        return get(url)
    terms = [t for t in match["terms"].split("/") if t]
    page = int(match["page"] or 1)
    if len(terms) == 2 and page == 1:
        brand_url = _results_url(parsed._replace(query=""), terms[:1], 1)
        try:
            brand_html = get(brand_url)
        except RuntimeError as exc:
            if str(exc) != "HTTP 404":
                raise
            terms = []  # no cars of the brand: neither of its pages exists
            url = _results_url(parsed, terms, page)
        else:
            if not _model_page_is_enough(brand_html, *terms):
                terms.pop()
                url = _results_url(parsed, terms, page)
                if url == brand_url:
                    return brand_html
    while True:
        try:
            return get(url)
        except RuntimeError as exc:
            if str(exc) != "HTTP 404" or not terms:
                raise
        terms.pop()
        url = _results_url(parsed, terms, page)


def filtered_url(url: str, filters: dict[str, Any]) -> str:
    """Add the search filters to a results URL. A brand or parameter already in
    the URL is kept. A model without a brand is ignored."""
    parsed = urlparse(url)
    brand, model = filters.get("brand"), filters.get("model")
    if brand and parsed.path.rstrip("/") == PATH_PREFIX:
        terms = [f"m-{_BRAND_SLUGS.get(brand) or slugify(brand)}"]
        if model:
            terms.append(f"m-{_MODEL_SLUGS.get((brand, model)) or slugify(model)}")
        parsed = urlparse(_results_url(parsed, terms, 1))

    query = parse_qs(parsed.query)
    values: dict[str, str] = {}
    transmission = _TRANSMISSION_VALUES.get(filters.get("transmission") or "")
    if transmission:
        values["t"] = transmission
    min_km, max_km = filters.get("min_km"), filters.get("max_km")
    if min_km is not None or max_km is not None:
        low = 0 if min_km is None else min_km
        high = _MAX_KM if max_km is None else max_km
        values["kms"] = f"{low}-{high}"
    for param, value in values.items():
        if param not in query:
            query[param] = [value]
    return urlunparse(parsed._replace(query=urlencode(query, doseq=True)))


def is_results_page(html: str) -> bool:
    """Whether the page is a results page, even one with no cars."""
    return bool(Selector(html).css(".woocommerce-result-count"))


def _text(nodes: Any) -> str:
    """The text of the first node, with single spaces. Empty without nodes."""
    return " ".join(str(nodes[0].get_all_text()).split()) if nodes else ""


def _to_int(value: Any) -> int | None:
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _price(text: str) -> tuple[int | float | None, str | None]:
    """The price as the site shows it: "$ 13.249.999" or "USD 54.900"."""
    amount = parse_es_ar_number(text)
    if not amount:
        return None, None
    if "USD" in text or "U$S" in text:
        return amount, "USD"
    return (amount, "ARS") if "$" in text else (None, None)


def _is_catalog_link(link: str) -> bool:
    """Whether a link read from a page stays in the site's used catalog. Any
    other one would be fetched by the backend or shown to the user."""
    parsed = urlparse(link)
    return parsed.scheme == "https" and parsed.netloc == HOSTNAME and parsed.path.startswith(PATH_PREFIX + "/")


def parse_listing_cards(html: str, base_url: str) -> list[dict[str, Any]]:
    """One card per car in a results page. A price in another currency than
    CARD_CURRENCY is left out: the car page gives it with its currency."""
    cards: list[dict[str, Any]] = []
    seen: set[str] = set()
    for anchor in Selector(html).css("a[data-id]"):
        href = anchor.attrib.get("href", "")
        link = urljoin(base_url, href)
        if not href or link in seen or not _is_catalog_link(link):
            continue
        seen.add(link)
        title = _text(anchor.css("h3"))
        # The paragraph right before the specs: "Oportunidad" cards have another one first
        version = _text(anchor.xpath(".//ul/preceding-sibling::p[1]"))
        items = [" ".join(str(li.get_all_text()).split()) for li in anchor.css("li")]
        # "2013 | 140.500 km"
        year, _, km = next((i for i in items if "|" in i), "").partition("|")
        transmission = next((i.partition(" ")[2] for i in items if i.startswith("Transmisión")), None)
        price, currency = _price(_text(anchor.css("h2")))
        brand, model = split_brand_model(title)
        cards.append(
            {
                "name": " ".join(p for p in (title, version) if p) or None,
                "brand": brand,
                "model": model,
                "link": link,
                "year": _to_int(year),
                "km": parse_es_ar_number(km),
                "transmission": transmission or None,
                "price": price if currency == CARD_CURRENCY else None,
            }
        )
    return cards


def _feature(page: Selector, title: str) -> str | None:
    """A value of the technical sheet, by its label."""
    for item in page.css(".feature-item"):
        if _text(item.css(".feature-title")) == title:
            return _text(item.css(".feature-detail")) or None
    return None


def _summary_field(page: Selector, selector: str, index: int) -> str | None:
    """A "|" separated field of one of the two lines under the title."""
    fields = [f.strip() for f in _text(page.css(selector)).split("|")]
    return fields[index] or None if len(fields) > index else None


def parse_listing_details(html: str, url: str) -> dict[str, Any]:
    """Fields of one car, from its page. Missing fields are None."""
    page = Selector(html)
    main = page.css("main[data-brand]")
    if not main:
        raise ValueError("Listing not available (not a car page)")
    data = main[0].attrib
    raw_brand = data.get("data-brand", "").strip()
    raw_model = data.get("data-model", "").strip()
    brand = canonical_brand(raw_brand)
    name = _text(main[0].css("h1")) or " ".join(p for p in (raw_brand, raw_model) if p) or None
    version = (name or "").removeprefix(f"{raw_brand} {raw_model}").strip()
    # The visible price: `data-price` holds dollar prices converted to pesos
    price, currency = _price(_text(page.css(".ac-product-financia-price")))
    # Redirects can answer with another car: the link must match the data
    canonical = page.css('link[rel="canonical"]')
    link = canonical[0].attrib.get("href", "") if canonical else ""
    # First line: "1.6 Hatchback | Usado | Nafta". Second: "2013 | 140.500 km | Blanco"
    parts = [
        version,
        _summary_field(page, ".ac-product-short-desc.firstOne", 2),
        _feature(page, "Segmento"),
    ]
    return {
        "name": name,
        "brand": brand,
        "model": canonical_model(brand, raw_model),
        "year": _to_int(data.get("data-ano")),
        "km": parse_es_ar_number(data.get("data-kms")),
        "price_original": price,
        "currency_original": currency,
        "transmission": _feature(page, "Tipo de transmisión"),
        "color": _summary_field(page, ".ac-product-short-desc.secondOne", 2),
        "characteristics": ", ".join(p for p in parts if p) or None,
        "link": link if _is_catalog_link(link) else url,
    }


def next_page_url(html: str, current_url: str) -> str | None:
    """URL of the next results page, if the pagination links to it.

    The brand and model come from the link, since `fetch` may have answered with
    a broader page than the one asked. The query comes from `current_url`: the
    site caches its links with old query strings."""
    parsed = urlparse(current_url)
    match = _RESULTS_PATH.match(parsed.path)
    if match is None:
        return None
    terms = [t for t in match["terms"].split("/") if t]
    following = int(match["page"] or 1) + 1
    for anchor in Selector(html).css("a[href]"):
        linked = _RESULTS_PATH.match(urlparse(anchor.attrib["href"]).path)
        if linked and linked["page"] == str(following):
            linked_terms = [t for t in linked["terms"].split("/") if t]
            if linked_terms == terms[: len(linked_terms)]:
                return _results_url(parsed, linked_terms, following)
    return None

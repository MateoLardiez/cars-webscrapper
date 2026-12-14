"""Shared adapter for dealer sites built on the Asofix platform.

Those sites are a Next.js front over their own JSON API, so nothing is read from
the HTML. The URLs the backend sees are still the site's own pages (results:
/usados, car: /usados/<id>_<slug>). `fetch` turns each URL into a GET of the
API and returns the JSON answer, which the `parse_*` functions read:

- results: /api/catalog?page=N&per_page=...&car_condition=used&...
- car: /api/catalog/<id> (HTTP 404 when the car does not exist)

Some sites have no API for one car (/api/catalog/<id> is a 404): their car page
is rendered on the server, so the car is read from the data embedded in it.

Each site is an `AsofixSite` (hostname, site id and how it differs). The site
module exposes the bound methods as module attributes, as the registry expects.

The API answers HTTP 500 to a parameter it does not know, so only filters
checked against a real site are sent: km (both ends inclusive) and
transmission. Price is not sent because a catalog mixes pesos and dollars, and
brand and model are not sent because `model_name` only matches the exact name
("Gol" would miss "GOL TREND"). The backend filters those on the cards.
"""

import json
import re
import time
from dataclasses import dataclass
from typing import Any, Callable
from urllib.parse import parse_qs, urlencode, urlparse, urlunparse

from scrapling.fetchers import Fetcher

from .catalog import canonical_brand, canonical_model, normalize, slugify
from .errors import ListingGone
from .pacing import request_turn

PATH_PREFIX = "/usados"
CARD_CURRENCY = "ARS"
PAGE_SIZE = 100
# robots.txt of the Asofix sites asks for `Crawl-delay: 1`
CRAWL_DELAY_SECONDS = 1.0
RETRY_DELAY_SECONDS = 2.0
# The sites show a price below this as dollars ("USD 43.900"), whatever the
# currency the API names, and a price above it as pesos
USD_PRICE_LIMIT = 1_000_000

_TRANSMISSIONS = {"manual": "MANUAL", "automatic": "AUTOMATICO"}
# Search filter -> query parameter of the results URL. Only the ones `fetch` sends
_FILTER_PARAMS = ("min_km", "max_km", "transmission")
# A chunk of the data a Next.js server-rendered page embeds, as a JSON string
_PAGE_CHUNK = re.compile(r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)')
# The title of the page a site shows (with HTTP 200) for a car that does not exist
_MISSING_CAR_TITLE = "<title>Auto no encontrado"

Get = Callable[[str], str]


def _send(url: str) -> tuple[int, bytes | str]:
    page = Fetcher.get(url, impersonate="chrome", stealthy_headers=True)
    return page.status, page.body


def _is_transient(status: int) -> bool:
    return status == 0 or status == 429 or status >= 500


def _get(
    url: str,
    send: Callable[[str], tuple[int, bytes | str]] = _send,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.time,
) -> str:
    """The body of a GET of the API. Each request waits its turn, so those to a
    site are never closer than its crawl delay, also across searches running at
    once. A network error, 429 or 5xx is retried once, so one blip does not lose
    a page or a car."""

    def paced_send() -> tuple[int, bytes | str]:
        with request_turn(urlparse(url).hostname or "", CRAWL_DELAY_SECONDS, sleep=sleep, clock=clock):
            return send(url)

    try:
        status, body = paced_send()
    except Exception:
        status, body = 0, b""
    if _is_transient(status):
        sleep(RETRY_DELAY_SECONDS)
        status, body = paced_send()  # a second failure raises to the caller
    if status != 200:
        raise RuntimeError(f"HTTP {status}")
    return body.decode("utf-8") if isinstance(body, bytes) else str(body)


def _params(url: str) -> dict[str, str]:
    return {name: values[0] for name, values in parse_qs(urlparse(url).query).items()}


def _to_int(value: Any) -> int | None:
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _text(value: Any) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def _display(text: str | None) -> str | None:
    """The API writes labels in upper case ("AUTOMATICO", "NAFTA")."""
    return text.capitalize() if text else None


def _name(brand: str | None, raw_model: str | None, version: str | None) -> str | None:
    """The site's own model wording, not the catalog one: "GOL TREND" stays,
    while `model` says "Gol"."""
    return " ".join(p for p in (brand, raw_model, version) if p) or None


def price_and_currency(sale_price: Any) -> tuple[int | None, str | None]:
    """The price and its currency, read the way the site shows them."""
    amount = _to_int(sale_price)
    if not amount or amount <= 0:
        return None, None
    return amount, "USD" if amount < USD_PRICE_LIMIT else "ARS"


def car_from_page(html: str) -> dict[str, Any]:
    """The car embedded in a server-rendered car page, with the same fields the
    API gives for one car. A page without it raises: `ListingGone` when it is the
    site's page for a missing car."""
    data = "".join(json.loads(chunk) for chunk in _PAGE_CHUNK.findall(html))
    marker = '"car":'
    start = data.find(marker + "{")
    if start < 0:
        if _MISSING_CAR_TITLE in html:
            raise ListingGone("Listing not available (car not found)")
        raise ValueError("No car data in the page")
    car, _end = json.JSONDecoder().raw_decode(data, start + len(marker))
    return car


@dataclass(frozen=True)
class AsofixSite:
    site_id: str
    hostname: str
    # Brands (as the API writes them) that are not cars, e.g. a motorcycle dealer
    excluded_brands: tuple[str, ...] = ()
    # Branches whose stock the site shows. Empty: the whole catalog of the API
    car_lot_ids: tuple[str, ...] = ()
    # Whether car pages are /usados/<id>_<slug>; otherwise just /usados/<id>
    slug_links: bool = True
    # Read one car from its page instead of from /api/catalog/<id>
    details_from_page: bool = False

    @property
    def start_url(self) -> str:
        return f"https://{self.hostname}{PATH_PREFIX}"

    def _api_url(self, path: str, query: dict[str, Any] | None = None) -> str:
        url = f"https://{self.hostname}/api/catalog{path}"
        return f"{url}?{urlencode(query, doseq=True)}" if query else url

    def _car_id(self, url: str) -> str | None:
        """The car id when the URL is a car page (/usados/<id>[_<slug>])."""
        path = urlparse(url).path
        if not path.startswith(PATH_PREFIX + "/"):
            return None
        slug = path.removeprefix(PATH_PREFIX + "/").strip("/")
        return slug.split("_", 1)[0] or None

    def _link(self, car_id: str, brand: str | None, model: str | None,
              version: str | None, year: int | None) -> str:
        """The car page, written the way the site links it."""
        page = f"https://{self.hostname}{PATH_PREFIX}/{car_id}"
        if not self.slug_links:
            return page
        slug = slugify(" ".join(str(p) for p in (brand, model, version, year) if p))
        return f"{page}_{slug}"

    def _excluded(self, brand: str | None) -> bool:
        return normalize(brand or "") in {normalize(b) for b in self.excluded_brands}

    def fetch(self, url: str, get: Get = _get) -> str:
        """The API answer (JSON text) for a car page or a results page URL. A car
        read from its page is given the shape of the API answer."""
        car_id = self._car_id(url)
        if car_id is not None:
            if self.details_from_page:
                page_url = f"https://{self.hostname}{PATH_PREFIX}/{car_id}"
                return json.dumps({"data": car_from_page(get(page_url))})
            return get(self._api_url(f"/{car_id}"))
        if urlparse(url).path.rstrip("/") != PATH_PREFIX:
            raise ValueError("Not a results or car page of the site")
        params = _params(url)
        query: dict[str, Any] = {
            "page": str(_to_int(params.get("page")) or 1),
            "per_page": str(PAGE_SIZE),
            "car_condition": "used",
            "only_available_stock": "true",
            "include_stock_info": "true",
        }
        if self.car_lot_ids:
            query["car_lot_id[]"] = list(self.car_lot_ids)
        min_km, max_km = _to_int(params.get("min_km")), _to_int(params.get("max_km"))
        if min_km is not None:
            query["from_kms"] = str(min_km)
        if max_km is not None:
            query["to_kms"] = str(max_km)
        transmission = _TRANSMISSIONS.get(params.get("transmission") or "")
        if transmission:
            query["car_transmission"] = transmission
        return get(self._api_url("", query))

    def filtered_url(self, url: str, filters: dict[str, Any]) -> str:
        """Add the search filters the API can apply to a results URL. A parameter
        already in the URL is kept."""
        parsed = urlparse(url)
        query = parse_qs(parsed.query)
        for param in _FILTER_PARAMS:
            value = filters.get(param)
            if value is not None and value != "" and param not in query:
                query[param] = [str(value)]
        return urlunparse(parsed._replace(query=urlencode(query, doseq=True)))

    def is_results_page(self, text: str) -> bool:
        """Whether the text is an API answer to a results query, even one with no cars."""
        try:
            answer = json.loads(text)
        except ValueError:
            return False
        return (isinstance(answer, dict) and isinstance(answer.get("data"), list)
                and isinstance(answer.get("pagination"), dict))

    def parse_listing_cards(self, text: str, base_url: str) -> list[dict[str, Any]]:
        """One card per car in a results answer. A price in another currency
        than CARD_CURRENCY is left out: the car page gives it with its currency."""
        cards = []
        for item in json.loads(text).get("data") or []:
            raw_brand = _text(item.get("brand_name"))
            if not item.get("id") or self._excluded(raw_brand):
                continue
            raw_model, version = _text(item.get("model_name")), _text(item.get("version"))
            year = _to_int(item.get("year"))
            brand = canonical_brand(raw_brand)
            model = canonical_model(brand, raw_model)
            price, currency = price_and_currency((item.get("price") or {}).get("sale_price"))
            cards.append({
                "name": _name(brand, raw_model, version),
                "brand": brand,
                "model": model,
                "link": self._link(item["id"], raw_brand, raw_model, version, year),
                "year": year,
                "km": _to_int(item.get("kilometres")),
                "transmission": _display(_text(item.get("car_transmission"))),
                "price": price if currency == CARD_CURRENCY else None,
            })
        return cards

    def parse_listing_details(self, text: str, url: str) -> dict[str, Any]:
        """Fields of one car, from the API answer for its id. The site shows
        no color, so there is none."""
        car = json.loads(text).get("data")
        if not isinstance(car, dict) or not car.get("id"):
            raise ValueError("No car data in the API answer")
        if car.get("published") is False or car.get("deletedAt"):
            raise ListingGone("Listing not available (not published)")
        if not car.get("published"):
            raise ValueError("The API answer does not say whether the car is published")
        raw_brand, raw_model = _text(car.get("brand")), _text(car.get("model"))
        version = _text(car.get("version"))
        year = _to_int(car.get("año"))
        brand = canonical_brand(raw_brand)
        model = canonical_model(brand, raw_model)
        price, currency = price_and_currency(car.get("sale_price"))
        # The API gives each spec under two names (long and short code)
        parts = [
            version,
            _display(_text(car.get("COMBUSTIBLE") or car.get("COMBU"))),
            _text(car.get("SEGMENTO") or car.get("CLASI")),
        ]
        return {
            "name": _name(brand, raw_model, version),
            "brand": brand,
            "model": model,
            "year": year,
            "km": _to_int(car.get("kilometros")),
            "price_original": price,
            "currency_original": currency,
            "transmission": _display(_text(car.get("TRANSMI") or car.get("CAJAV"))),
            "color": None,
            "characteristics": ", ".join(p for p in parts if p) or None,
            "link": self._link(car["id"], raw_brand, raw_model, version, year),
            # Dealers on the Asofix platform share cars under the same id, so the
            # search saves a car only once even if several of these sites list it
            "dedupe_key": f"asofix:{car['id']}",
        }

    def next_page_url(self, text: str, current_url: str) -> str | None:
        """The results URL of the next page, if the answer says there is one."""
        pagination = json.loads(text).get("pagination") or {}
        current = _to_int(pagination.get("page")) or 1
        total = _to_int(pagination.get("pages")) or 1
        if current >= total:
            return None
        parsed = urlparse(current_url)
        query = parse_qs(parsed.query)
        query["page"] = [str(current + 1)]
        return urlunparse(parsed._replace(query=urlencode(query, doseq=True)))

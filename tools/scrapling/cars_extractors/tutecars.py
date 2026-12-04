"""TuteCars (tutecars.com.ar) adapter.

The site is a Next.js app over Firebase with no public API.

- results (/buscar): the HTML only has the first 12 cars. With a year in the URL
  the page asks its own server for every car (up to 1000) once it loads, so it is
  opened in a browser and the answer to that request of the page is read. The
  adapter never builds the request itself.
- car (/auto/<id>): rendered on the server, read from the data embedded in it.

`fetch` returns the results as JSON ({"cars": [...]}) and a car page as its HTML.
The site has no color and mixes pesos and dollars. All cars come in one page and
the backend filters them, so no search filter goes in the URL.
"""

import json
import re
import time
from typing import Any, Callable
from urllib.parse import quote, unquote, urlparse

from scrapling.fetchers import Fetcher, StealthyFetcher

from .catalog import canonical_brand, canonical_model, normalize
from .errors import ListingGone

SITE_ID = "tutecars"
HOSTNAME = "tutecars.com.ar"
PATH_PREFIX = "/buscar"
CAR_PREFIX = "/auto"
EXTRA_PATH_PREFIXES = (CAR_PREFIX,)
START_URL = f"https://{HOSTNAME}{PATH_PREFIX}"
CARD_CURRENCY = "ARS"
DETAILS_CONCURRENCY = 3  # the site has no robots.txt, so no `Crawl-delay`
# Every car is from this year or later, so this filter hides none
ALL_CARS_URL = f"{START_URL}?minYear=1900"
# "Next page" of a list the site says is not complete: reading it fails
BEYOND_URL = f"{START_URL}?beyond=1"

RETRY_DELAY_SECONDS = 2.0
_LOAD_ATTEMPTS = 2
_WAIT_STEP_MS = 250
_WAIT_STEPS = 80  # 20 seconds

_CARS_MARKER = '{"cars":['
# What is kept of each car. The site also sends the name and phone of its agent
_CAR_FIELDS = ("id", "brand", "model", "version", "year", "price", "currency",
               "mileage", "transmission", "vehicleType", "published")
# A chunk of the data a Next.js server-rendered page embeds, as a JSON string
_PAGE_CHUNK = re.compile(r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)')
_PAGE_CAR = re.compile(r'"car":(?=\{)')

_MOTORCYCLE_BRANDS = {"yamaha", "kymco"}
_TRANSMISSIONS = {"Automatic": "Automatico"}
_FUELS = {"Gasoline": "Nafta", "Hybrid": "Híbrido"}

Send = Callable[[str], tuple[int, bytes | str]]
Get = Callable[[str], str]


def _send(url: str) -> tuple[int, bytes | str]:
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


def _load(url: str, browse: Callable[..., Any]) -> str | None:
    """Open the page once. The answer it gets with its cars, if it arrives.

    The answer is read on its way to the page: the browser sometimes aborts that
    request while it is still downloading, and then the body cannot be read from
    the page's side. The request goes out as the page wrote it."""
    found: list[str] = []

    def keep_cars(route: Any) -> None:
        if route.request.method != "POST":
            route.fallback()
            return
        try:
            response = route.fetch()
            text = response.text()
            if response.status == 200 and _CARS_MARKER in text:
                found.append(text)
            route.fulfill(response=response)
        except Exception:  # the page may be gone, or the request failed
            return

    def wait_for_cars(page: Any) -> None:
        for _ in range(_WAIT_STEPS):
            if found:
                return
            page.wait_for_timeout(_WAIT_STEP_MS)

    browse(
        url,
        headless=True,
        disable_resources=True,  # no images, fonts or styles: only the data matters
        google_search=False,
        page_setup=lambda page: page.route(lambda to: urlparse(to).path == PATH_PREFIX, keep_cars),
        page_action=wait_for_cars,
    )
    # Scrapling only logs an error of `page_action`, so the result is checked here
    return found[0] if found else None


def _render(url: str, browse: Callable[..., Any] = StealthyFetcher.fetch) -> str:
    """The answer the results page gets with its cars. A load that does not get
    it is tried once more."""
    for _attempt in range(_LOAD_ATTEMPTS):
        answer = _load(url, browse)
        if answer is not None:
            return answer
    raise RuntimeError("The page did not load its cars")


def fetch(url: str, render: Get = _render, get: Get = _get) -> str:
    """The HTML of a car page, or every car of the site (JSON text) for the results URL."""
    if url == BEYOND_URL:
        raise RuntimeError("TuteCars has more cars than its results page loads: the rest were not read")
    path = urlparse(url).path
    if path.startswith(CAR_PREFIX + "/"):
        return get(url)
    if path.rstrip("/") != PATH_PREFIX:
        raise ValueError("Not a TuteCars results or car page")
    answer = render(ALL_CARS_URL)
    start = answer.find(_CARS_MARKER)
    if start < 0:
        raise ValueError("No cars in the answer of the results page")
    data, _end = json.JSONDecoder().raw_decode(answer, start)
    cars = [{k: car[k] for k in _CAR_FIELDS if k in car} for car in data["cars"]]
    return json.dumps({"cars": cars, "hasMore": bool(data.get("hasMore"))})


def is_results_page(text: str) -> bool:
    """Whether the text is the list of cars, even an empty one."""
    try:
        return isinstance(json.loads(text).get("cars"), list)
    except (ValueError, AttributeError):
        return False


def _text(value: Any) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def _number(value: Any) -> int | None:
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _price(car: dict[str, Any]) -> tuple[int | None, str | None]:
    amount, currency = _number(car.get("price")), _text(car.get("currency"))
    return (amount, currency) if amount and amount > 0 and currency else (None, None)


def _is_listed_car(car: dict[str, Any]) -> bool:
    """Published, and not a motorcycle."""
    return (
        bool(car.get("published"))
        and car.get("vehicleType") != "motorcycle"
        and normalize(_text(car.get("brand")) or "") not in _MOTORCYCLE_BRANDS
    )


def _common_fields(car: dict[str, Any]) -> dict[str, Any]:
    """The fields both the card and the car page give."""
    brand = canonical_brand(_text(car.get("brand")))
    raw_model = _text(car.get("model"))
    transmission = _text(car.get("transmission"))
    return {
        "name": " ".join(p for p in (brand, raw_model, _text(car.get("version"))) if p) or None,
        "brand": brand,
        "model": canonical_model(brand, raw_model),
        "year": _number(car.get("year")),
        "km": _number(car.get("mileage")),
        "transmission": _TRANSMISSIONS.get(transmission or "", transmission),
    }


def _link(car_id: str) -> str:
    return f"https://{HOSTNAME}{CAR_PREFIX}/{quote(car_id, safe='')}"


def parse_listing_cards(text: str, base_url: str) -> list[dict[str, Any]]:
    """One card per car. A price in another currency than CARD_CURRENCY is left
    out: the car page gives it with its currency."""
    cards = []
    for car in json.loads(text)["cars"]:
        if not _text(car.get("id")) or not _is_listed_car(car):
            continue
        price, currency = _price(car)
        cards.append({
            **_common_fields(car),
            "link": _link(car["id"]),
            "price": price if currency == CARD_CURRENCY else None,
        })
    return cards


def _page_car(html: str, car_id: str) -> dict[str, Any] | None:
    """The car with this id in the page data. The page also embeds related cars."""
    data = "".join(json.loads(chunk) for chunk in _PAGE_CHUNK.findall(html))
    decoder = json.JSONDecoder()
    for match in _PAGE_CAR.finditer(data):
        car, _end = decoder.raw_decode(data, match.end())
        if car.get("id") == car_id:
            return car
    return None


def parse_listing_details(html: str, url: str) -> dict[str, Any]:
    """Fields of one car, from its page. The site shows no color."""
    car_id = unquote(urlparse(url).path.removeprefix(CAR_PREFIX + "/").strip("/"))
    car = _page_car(html, car_id)
    # A removed car answers 404: a page without the car is one that cannot be read
    if car is None:
        raise ValueError("No data of the car in the page")
    if not _is_listed_car(car):
        raise ListingGone("Listing not available (not a published car)")
    price, currency = _price(car)
    fuel = _text(car.get("fuel"))
    parts = [_text(car.get("version")), _text(car.get("motor")), _FUELS.get(fuel or "", fuel)]
    return {
        **_common_fields(car),
        "price_original": price,
        "currency_original": currency,
        "color": None,
        "characteristics": ", ".join(p for p in parts if p) or None,
        "link": _link(car_id),
    }


def next_page_url(text: str, current_url: str) -> str | None:
    """None when the first page has every car. If the site says there are more,
    a URL that fails: the cars read stay saved and the site is reported failed."""
    return BEYOND_URL if json.loads(text).get("hasMore") else None

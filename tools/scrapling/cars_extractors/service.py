"""Extraction operations shared by the CLI. All data is read with code, never by an LLM.

Every result has `supported`: False means the site has no adapter, so the caller
should fall back to the generic agent.
"""

import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from typing import Any, Callable, ContextManager
from urllib.parse import urlparse

from scrapling.fetchers import StealthyFetcher

from .errors import ListingGone
from .http import BROWSER_LIMITS
from .http import fetch as http_fetch
from .http import send_with_retry
from .pacing import request_turn
from .registry import get_adapter, get_link_adapter, list_sites as registered_sites

MAX_BATCH = 10
# No link of a batch is started after this. The backend kills the process at 180 s
# and the whole batch is lost: this leaves room for the links already in progress
BATCH_SECONDS = 75
UNSUPPORTED = {"supported": False, "error": "No adapter for this site."}
_GONE_STATUSES = ("HTTP 404", "HTTP 410")


def _fetch_html(url: str, sleep: Callable[[float], None] = time.sleep) -> str:
    """HTTP first (cheap). Stealth browser only if blocked. On a site with a
    `CRAWL_DELAY_SECONDS`, each of those requests waits its turn."""
    delay = getattr(get_adapter(url), "CRAWL_DELAY_SECONDS", None)

    def turn() -> ContextManager[None]:
        return request_turn(urlparse(url).hostname or "", delay) if delay else nullcontext()

    def send() -> tuple[int, Any]:
        with turn():
            page = http_fetch(url)
        return page.status, page

    status, page = send_with_retry(send, sleep)
    if status == 200:
        return page.html_content
    if status not in (403, 429) and status < 500:
        raise RuntimeError(f"HTTP {status}")  # 404 and similar: a browser will not help
    # One attempt: a retry of the browser's own would also skip the delay
    with turn():
        page = StealthyFetcher.fetch(url, headless=True, network_idle=True, **BROWSER_LIMITS)
    if page.status != 200:
        raise RuntimeError(f"HTTP {page.status}")
    return page.html_content


FetchHtml = Callable[[str], str]


def _fetcher(adapter: Any, fetch_html: FetchHtml | None) -> FetchHtml:
    """The injected fetch (tests), else the adapter's own (a site read through an
    API, not a GET of the page), else a plain page fetch."""
    if fetch_html is not None:
        return fetch_html
    return getattr(adapter, "fetch", _fetch_html)


def site_info(url: str) -> dict[str, Any]:
    """Whether the site has an adapter, the currency its result cards use and the
    limits of a slow one: `max_pages` of a search, `details_batch` per call."""
    adapter = get_adapter(url)
    if adapter is None:
        return dict(UNSUPPORTED)
    limits = {"max_pages": "MAX_PAGES", "details_batch": "DETAILS_BATCH"}
    return {
        "supported": True,
        "currency": getattr(adapter, "CARD_CURRENCY", None),
        **{key: getattr(adapter, name) for key, name in limits.items() if hasattr(adapter, name)},
    }


def list_sites() -> dict[str, Any]:
    """The sites with an adapter and the URL each search starts from."""
    return {"sites": registered_sites()}


def list_listings(
    url: str,
    filters: dict[str, Any] | None = None,
    fetch_html: FetchHtml | None = None,
) -> dict[str, Any]:
    """Cards of a results page (name, link, year, km, transmission, price, currency)
    and the next page URL.

    `filters` (min_km, max_km, min_price, max_price in the card currency,
    transmission) narrow the results when the adapter can put them in the URL.
    They only reduce the pages to read: the caller still checks every listing.

    `currency` is the site's card currency, not always the one of `price`: a
    card price may be in pesos or dollars.
    """
    adapter = get_adapter(url)
    if adapter is None:
        return dict(UNSUPPORTED)
    target = adapter.results_url(url) if hasattr(adapter, "results_url") else url
    if filters and hasattr(adapter, "filtered_url"):
        target = adapter.filtered_url(target, filters)
    try:
        html = _fetcher(adapter, fetch_html)(target)
        listings = adapter.parse_listing_cards(html, target)
        # An adapter that can tell a results page with no cars from another page
        # (e.g. an API answer) defines `is_results_page`: zero cars is then a result
        if not listings and not getattr(adapter, "is_results_page", lambda _text: False)(html):
            raise ValueError("No listing cards found. This page is not a results page.")
        # The link ends up as an `href` in the UI, so it must be of the site
        own = [card for card in listings if get_link_adapter(card["link"]) is adapter]
        if listings and not own:
            raise ValueError(f"No listing card links to the {adapter.SITE_ID} site")
        currency = getattr(adapter, "CARD_CURRENCY", None)
        return {
            "supported": True,
            "url_used": target,
            "listings": [{**card, "currency": currency} for card in own],
            "next_page_url": adapter.next_page_url(html, target),
        }
    except Exception as exc:  # reported to the caller as data, not as a crash
        return {"supported": True, "error": f"{type(exc).__name__}: {exc}"}


def _is_gone(exc: Exception, adapter: Any) -> bool:
    """Whether the error means the car does not exist, not that reading it failed.
    An adapter whose car URL is not what is fetched (e.g. every car goes through
    one API endpoint) sets `NOT_FOUND_IS_GONE = False`: a 404 is then an error."""
    if isinstance(exc, ListingGone):
        return True
    return getattr(adapter, "NOT_FOUND_IS_GONE", True) and str(exc) in _GONE_STATUSES


def get_listing_details(
    urls: list[str],
    fetch_html: FetchHtml | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> dict[str, Any]:
    """Full fields of each listing, read from its own page. One failing URL does
    not fail the batch: it gets an `error` instead of a `listing`, plus
    `gone: true` when the car does not exist any more.

    An adapter reads up to `DETAILS_CONCURRENCY` links at once (default 1). Only
    a site whose robots.txt asks for no `Crawl-delay` may declare more. The
    results keep the order of `urls`.

    A batch is of one site, the one of its first valid link. Any other URL gets
    an `error` without being requested: links come from scraped pages.

    A link not started `BATCH_SECONDS` after the call gets an `error` too, so
    the backend gets the links already read."""
    deadline = clock() + BATCH_SECONDS
    if not urls:
        return {"supported": True, "error": "urls is empty"}
    if len(urls) > MAX_BATCH:
        return {"supported": True, "error": f"Too many urls, send at most {MAX_BATCH} per call."}
    adapter = next(filter(None, map(get_link_adapter, urls)), None)
    if adapter is None:
        return dict(UNSUPPORTED)
    fetch = _fetcher(adapter, fetch_html)

    def one(url: str) -> dict[str, Any]:
        if get_link_adapter(url) is not adapter:
            return {"url": url, "error": f"ValueError: Not a URL of the {adapter.SITE_ID} site"}
        if clock() >= deadline:
            return {"url": url, "error": "TimeoutError: Not read, the batch ran out of time"}
        try:
            listing = adapter.parse_listing_details(fetch(url), url)
            # A link outside the site gives way to the requested URL, already checked
            if get_link_adapter(listing["link"]) is not adapter:
                listing = {**listing, "link": url}
            return {"url": url, "listing": listing}
        except Exception as exc:
            failure = {"url": url, "error": f"{type(exc).__name__}: {exc}"}
            return {**failure, "gone": True} if _is_gone(exc, adapter) else failure

    with ThreadPoolExecutor(max_workers=getattr(adapter, "DETAILS_CONCURRENCY", 1)) as pool:
        return {"supported": True, "results": list(pool.map(one, urls))}

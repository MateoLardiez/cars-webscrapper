"""Grupo Quijada (grupoquijada.com.ar), an Asofix site. See `asofix.py`."""

from .asofix import CARD_CURRENCY, PATH_PREFIX, AsofixSite

# Its used catalog also lists BMW Motorrad motorcycles, priced in dollars
SITE = AsofixSite(site_id="grupoquijada", hostname="grupoquijada.com.ar", excluded_brands=("BMW MOTORRAD",))

SITE_ID = SITE.site_id
HOSTNAME = SITE.hostname
START_URL = SITE.start_url

fetch = SITE.fetch
filtered_url = SITE.filtered_url
is_results_page = SITE.is_results_page
parse_listing_cards = SITE.parse_listing_cards
parse_listing_details = SITE.parse_listing_details
next_page_url = SITE.next_page_url

__all__ = [
    "CARD_CURRENCY", "PATH_PREFIX", "SITE", "SITE_ID", "HOSTNAME", "START_URL", "fetch", "filtered_url",
    "is_results_page", "parse_listing_cards", "parse_listing_details", "next_page_url",
]

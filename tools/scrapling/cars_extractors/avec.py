"""AVEC (avec.com.ar), an Asofix site of the Grupo Quijada. See `asofix.py`.

Its catalog API gives the whole group's stock; the site shows only the branches
below. The ids are written as constants in the JavaScript of its /usados page
(not read from any endpoint), so if AVEC adds or changes a branch they have to
be copied here again from that page's `/api/catalog` request.
"""

from .asofix import CARD_CURRENCY, PATH_PREFIX, AsofixSite

CAR_LOT_IDS = ("e672cac3-7b4a-4fe3-89f6-a5e114820751", "c9e3985a-dba3-4124-b0f8-2de48882a558")

SITE = AsofixSite(
    site_id="avec",
    hostname="avec.com.ar",
    car_lot_ids=CAR_LOT_IDS,
    slug_links=False,
    details_from_page=True,
)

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

import re
from pathlib import Path

import pytest

from cars_extractors.kavak import next_page_url, results_url, parse_listing_cards, parse_listing_details
from cars_extractors.registry import get_adapter

FIXTURES = Path(__file__).parent / "fixtures"
# The requested slug says 2017 and "_se"; the page content says 2018 and "_s".
SLUG_URL = "https://www.kavak.com/ar/venta/ford-ka-15_se-hatchback-2017?id=562256"


@pytest.fixture
def detail_html() -> str:
    return (FIXTURES / "kavak_detail.html").read_text()


@pytest.fixture
def list_html() -> str:
    return (FIXTURES / "kavak_list.html").read_text()


def test_year_comes_from_the_page_not_the_slug(detail_html):
    details = parse_listing_details(detail_html, SLUG_URL)
    assert details["year"] == 2018
    assert details["name"] == "Ford Ka 1.5 S Hatchback 2018"


def test_json_ld_odometer_with_a_decimal_point_is_not_read_as_thousands(detail_html):
    assert '"value":147320' in detail_html
    html = detail_html.replace('"value":147320', '"value":147320.0')
    assert parse_listing_details(html, SLUG_URL)["km"] == 147320


def test_json_ld_odometer_is_always_a_whole_number(detail_html):
    html = detail_html.replace('"value":147320', '"value":147320.5')
    km = parse_listing_details(html, SLUG_URL)["km"]
    assert km == 147320
    assert isinstance(km, int)


def test_detail_fields(detail_html):
    details = parse_listing_details(detail_html, SLUG_URL)
    assert details["km"] == 147320
    assert details["price_original"] == 12209699
    assert details["currency_original"] == "ARS"
    assert details["model"] == "Ka"
    assert details["transmission"] == "Manual"
    assert details["color"] == "Gris"
    assert details["link"] == "https://www.kavak.com/ar/venta/ford-ka-15_s-hatchback-2018?id=562256"


def test_missing_field_is_none_and_never_taken_from_url(detail_html):
    html = detail_html.replace('"vehicleModelDate":"2018"', '"vehicleModelDate":null')
    assert parse_listing_details(html, SLUG_URL)["year"] is None


def test_page_without_car_data_raises():
    with pytest.raises(ValueError):
        parse_listing_details("<html></html>", SLUG_URL)


def test_cards(list_html):
    cards = parse_listing_cards(list_html, "https://www.kavak.com/ar/usados/ford")
    assert len(cards) == 3
    first = cards[0]
    assert first["name"] == "Ford Focus III"
    assert first["link"] == "https://www.kavak.com/ar/venta/ford-focus_iii-20_titanium-sedan-2019?id=562001"
    assert first["year"] == 2019
    assert first["km"] == 75368
    assert first["transmission"] == "Manual"
    assert first["price"] == 23434838


def test_cards_keep_the_cash_price_not_the_financed_one(list_html):
    cards = parse_listing_cards(list_html, "https://www.kavak.com/ar/usados/ford")
    assert [c["price"] for c in cards] == [23434838, 19198317, 22118363]


def test_card_with_a_single_price_keeps_it():
    html = (
        '<a href="/ar/venta/ford-ka-a-2019" data-testid="card-product-1"><h3>Ford • Ka</h3>'
        '<span class="card-product_cardProduct__priceSection__2GKb8">Precio desde</span>'
        '<span class="amount_uki-amount__large__price__2NvVx">20.030.000</span></a>'
    )
    card = parse_listing_cards(html, "https://www.kavak.com/ar/usados")[0]
    assert card["price"] == 20030000
    # It may be the financed price, so it is marked as a lower bound
    assert card["price_is_from"] is True


def test_cards_with_the_cash_price_apart_are_not_marked_as_from(list_html):
    cards = parse_listing_cards(list_html, "https://www.kavak.com/ar/usados/ford")
    assert [c["price_is_from"] for c in cards] == [False, False, False]


def test_details_keep_the_cash_price_not_the_financed_one():
    html = (FIXTURES / "kavak_detail_two_prices.html").read_text()
    details = parse_listing_details(html, "https://www.kavak.com/ar/venta/fiat-cronos?id=573923")
    assert details["price_original"] == 20652386
    assert details["currency_original"] == "ARS"


def test_details_without_the_cash_price_raise_instead_of_using_the_financed_one(detail_html):
    html = detail_html.replace("up-front-payment_upFrontPayment__amount__", "gone__")
    with pytest.raises(ValueError, match="cash price"):
        parse_listing_details(html, SLUG_URL)


def test_next_page(list_html):
    base = "https://www.kavak.com/ar/usados/ford"
    assert next_page_url(list_html, base) == base + "?page=1"
    assert next_page_url(list_html, base + "?page=2") == base + "?page=3"
    assert next_page_url(list_html, base + "?page=3") is None


def test_registry():
    assert get_adapter(SLUG_URL) is not None
    assert get_adapter("https://www.kavak.com/ar") is not None
    assert get_adapter("https://www.kavak.com/ar/") is not None
    assert get_adapter("https://www.kavak.com/mx/seminuevos") is None
    assert get_adapter("https://www.kavak.com/arxyz") is None
    assert get_adapter("https://example.com/cars") is None


def test_empty_car_node_is_rejected():
    html = (
        '<script type="application/ld+json">'
        '{"@graph":[{"@type":"Car","name":"No Existe 123  Undefined","model":"existe"}]}</script>'
    )
    with pytest.raises(ValueError):
        parse_listing_details(html, SLUG_URL)


def test_home_resolves_to_results_page():
    assert results_url("https://www.kavak.com/ar") == "https://www.kavak.com/ar/usados"
    assert results_url("https://www.kavak.com/ar/?x=1") == "https://www.kavak.com/ar/usados"
    assert results_url("https://www.kavak.com/ar/usados/ford") == "https://www.kavak.com/ar/usados/ford"


def test_filtered_url_adds_kavak_params():
    from cars_extractors.kavak import filtered_url

    url = filtered_url(
        "https://www.kavak.com/ar/usados",
        {"min_km": None, "max_km": 100000, "max_price": 15470300, "transmission": "manual"},
    )
    assert url == "https://www.kavak.com/ar/usados?max_km=100000&max_price=15470300&transmission=manual"


def test_filtered_url_maps_automatic_and_keeps_user_params():
    from cars_extractors.kavak import filtered_url

    url = filtered_url(
        "https://www.kavak.com/ar/usados?max_km=50000&page=2",
        {"max_km": 100000, "transmission": "automatic"},
    )
    assert url == "https://www.kavak.com/ar/usados?max_km=50000&page=2&transmission=automatico"


def test_filtered_url_is_idempotent():
    from cars_extractors.kavak import filtered_url

    filters = {"max_km": 100000, "transmission": "manual"}
    once = filtered_url("https://www.kavak.com/ar/usados", filters)
    assert filtered_url(once, filters) == once


def test_cards_carry_the_canonical_brand_and_model(list_html):
    cards = parse_listing_cards(list_html, "https://www.kavak.com/ar/usados/ford")
    assert [(c["brand"], c["model"]) for c in cards] == [("Ford", "Focus"), ("Ford", "Focus"), ("Ford", "Mondeo")]


def test_details_carry_the_canonical_brand_and_model(detail_html):
    details = parse_listing_details(detail_html, SLUG_URL)
    assert details["brand"] == "Ford"
    assert details["model"] == "Ka"


def test_details_normalize_a_model_variant(detail_html):
    html = detail_html.replace('"model":"Ka"', '"model":"Ka Plus"')
    assert parse_listing_details(html, SLUG_URL)["model"] == "Ka"


def test_details_without_brand_keywords_take_it_from_the_name(detail_html):
    html = re.sub(r'"keywords":"[^"]*"', '"keywords":""', detail_html)
    assert parse_listing_details(html, SLUG_URL)["brand"] == "Ford"


def test_filtered_url_puts_brand_and_model_in_query_params():
    from cars_extractors.kavak import filtered_url

    start = "https://www.kavak.com/ar/usados"
    assert filtered_url(start, {"brand": "Ford"}) == f"{start}?maker=ford"
    assert filtered_url(start, {"brand": "Ford", "model": "Ka"}) == f"{start}?maker=ford&model=ka"
    assert filtered_url(start, {"brand": "Citroën", "model": "C3"}) == f"{start}?maker=citroen&model=c3"
    assert (
        filtered_url(start, {"brand": "Ford", "model": "Ka", "max_km": 1000})
        == f"{start}?max_km=1000&maker=ford&model=ka"
    )


@pytest.mark.parametrize(
    "brand, maker",
    [
        # Kavak's filter value for Mercedes-Benz is "mercedes_benz" (seen on the site)
        ("Mercedes-Benz", "mercedes_benz"),
        # Same pattern for brands with no stock on Kavak to check against
        ("Alfa Romeo", "alfa_romeo"),
        ("Land Rover", "land_rover"),
    ],
)
def test_filtered_url_joins_the_words_of_a_brand_with_underscores(brand, maker):
    from cars_extractors.kavak import filtered_url

    start = "https://www.kavak.com/ar/usados"
    assert filtered_url(start, {"brand": brand}) == f"{start}?maker={maker}"


@pytest.mark.parametrize(
    "brand, model, expected",
    [
        # Kavak writes spaces as "_" and ignores a value it does not know
        ("Citroën", "C3 Aircross", "c3_aircross"),
        ("Renault", "Mégane", "megane"),
        ("Volkswagen", "T-Cross", "t-cross"),
        # Variants Kavak lists apart are asked for together
        ("Renault", "Sandero", "sandero%2Csandero_stepway"),
        ("Ford", "Focus", "focus%2Cfocus_ii%2Cfocus_iii"),
        ("Ford", "Fiesta", "fiesta%2Cfiesta_kinetic_design"),
        ("Renault", "Oroch", "duster_oroch"),
    ],
)
def test_filtered_url_writes_the_model_as_kavak_does(brand, model, expected):
    from cars_extractors.kavak import filtered_url

    start = "https://www.kavak.com/ar/usados"
    assert filtered_url(start, {"brand": brand, "model": model}).endswith(f"&model={expected}")


def test_filtered_url_reads_the_whole_brand_when_no_value_covers_the_model():
    from cars_extractors.kavak import filtered_url

    # Kavak lists "Onix +" apart and ignores its value
    start = "https://www.kavak.com/ar/usados"
    assert filtered_url(start, {"brand": "Chevrolet", "model": "Onix"}) == f"{start}?maker=chevrolet"


def test_filtered_url_ignores_a_model_without_brand_and_keeps_user_params():
    from cars_extractors.kavak import filtered_url

    start = "https://www.kavak.com/ar/usados"
    assert filtered_url(start, {"model": "Ka"}) == start
    assert filtered_url(f"{start}?maker=ford", {"brand": "Fiat"}) == f"{start}?maker=ford"


def test_site_identity():
    from cars_extractors import kavak

    assert kavak.SITE_ID == "kavak"
    assert kavak.START_URL == "https://www.kavak.com/ar/usados"
    assert get_adapter(kavak.START_URL) is kavak


def test_card_links_carry_the_car_id(list_html):
    cards = parse_listing_cards(list_html, "https://www.kavak.com/ar/usados")
    assert [c["link"].rsplit("?id=", 1)[1] for c in cards] == ["562001", "561376", "560976"]


def test_cards_sharing_a_slug_stay_distinct_by_id():
    html = (
        '<a href="https://www.kavak.com/ar/venta/ford-ka-se-2018" data-testid="card-product-1"><h3>Ford Ka</h3></a>'
        '<a href="https://www.kavak.com/ar/venta/ford-ka-se-2018" data-testid="card-product-2"><h3>Ford Ka</h3></a>'
        '<a href="https://www.kavak.com/ar/venta/ford-ka-se-2018" data-testid="card-product-2"><h3>Ford Ka</h3></a>'
    )
    links = [c["link"] for c in parse_listing_cards(html, "https://www.kavak.com/ar/usados")]
    assert links == [
        "https://www.kavak.com/ar/venta/ford-ka-se-2018?id=1",
        "https://www.kavak.com/ar/venta/ford-ka-se-2018?id=2",
    ]


def test_detail_link_without_id_stays_canonical(detail_html):
    url = "https://www.kavak.com/ar/venta/ford-ka-15_se-hatchback-2017"
    assert parse_listing_details(detail_html, url)["link"].endswith("ford-ka-15_s-hatchback-2018")


def test_reserved_cards_are_left_out():
    html = (
        '<a href="https://www.kavak.com/ar/venta/ford-ka-a-2019" data-testid="card-product-1">'
        "<div>Reservado</div><h3>Ford • Ka</h3></a>"
        '<a href="https://www.kavak.com/ar/venta/ford-ka-b-2019" data-testid="card-product-2">'
        "<h3>Ford • Ka</h3></a>"
    )
    cards = parse_listing_cards(html, "https://www.kavak.com/ar/usados")
    assert [c["link"] for c in cards] == ["https://www.kavak.com/ar/venta/ford-ka-b-2019?id=2"]


@pytest.mark.parametrize("href", [
    "https://example.com/ar/venta/ford-ka",
    "//example.com/ar/venta/ford-ka",
    "http://www.kavak.com/ar/venta/ford-ka",
    "https://www.kavak.com.example.com/ar/venta/ford-ka",
    "https://example.com\\@www.kavak.com/ar/venta/ford-ka",
    "https://www.kavak.com/mx/venta/ford-ka",
    "https://[broken/ar/venta/ford-ka",
])
def test_cards_linking_outside_the_site_are_left_out(href):
    html = (
        f'<a href="{href}" data-testid="card-product-1"><h3>Ford Ka</h3></a>'
        '<a href="/ar/venta/ford-ka-b-2019" data-testid="card-product-2"><h3>Ford Ka</h3></a>'
    )
    cards = parse_listing_cards(html, "https://www.kavak.com/ar/usados")
    assert [c["link"] for c in cards] == ["https://www.kavak.com/ar/venta/ford-ka-b-2019?id=2"]


def test_a_page_whose_cards_all_link_outside_the_site_is_not_an_empty_search():
    from cars_extractors.kavak import is_results_page

    assert not is_results_page('<a href="https://example.com/ar/venta/x" data-testid="card-product-1"></a>')


def test_a_detail_link_outside_the_site_is_replaced_by_the_requested_url(detail_html):
    html = detail_html.replace("https://www.kavak.com/ar/venta/ford-ka-15_s-hatchback-2018", "https://example.com/x")
    assert html != detail_html
    assert parse_listing_details(html, SLUG_URL)["link"] == SLUG_URL


def test_reserved_detail_page_is_rejected(detail_html):
    reserved = detail_html.replace("<body>", "<body><div>Este auto está reservado pero podría volver</div>", 1)
    assert "Este auto está reservado" in reserved
    with pytest.raises(ValueError, match="reserved"):
        parse_listing_details(reserved, SLUG_URL)

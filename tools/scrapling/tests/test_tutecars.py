import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from cars_extractors import tutecars
from cars_extractors.registry import get_adapter
from cars_extractors.service import get_listing_details, list_listings

FIXTURES = Path(__file__).parent / "fixtures"
ANSWER = (FIXTURES / "tutecars_list.txt").read_text()
DETAIL = (FIXTURES / "tutecars_detail.html").read_text()
LIST_URL = "https://tutecars.com.ar/buscar"
VENTO_URL = "https://tutecars.com.ar/auto/Volkswagen-Vento-Comfortline-2019"


def results(answer: str = ANSWER) -> str:
    return tutecars.fetch(LIST_URL, render=lambda _url: answer)


def car_page(**fields) -> str:
    car = {"id": "A-B-2020", "brand": "Ford", "model": "Ka", "year": 2020, "price": 10, "currency": "USD",
           "mileage": 5, "transmission": "Manual", "vehicleType": "hatchback", "published": True, **fields}
    chunk = json.dumps("1:" + json.dumps({"car": car}, separators=(",", ":")))
    return f"<script>self.__next_f.push([1,{chunk}])</script>"


@pytest.mark.parametrize("url", [LIST_URL, VENTO_URL])
def test_results_and_car_pages_belong_to_the_adapter(url):
    assert get_adapter(url) is tutecars


def test_other_paths_do_not_belong_to_the_adapter():
    assert get_adapter("https://tutecars.com.ar/automotores") is None


def test_results_page_is_rendered_with_the_url_that_loads_every_car():
    requested: list[str] = []
    tutecars.fetch(LIST_URL, render=lambda url: requested.append(url) or ANSWER)
    assert requested == ["https://tutecars.com.ar/buscar?minYear=1900"]


def test_cards_leave_out_motorcycles():
    names = [card["name"] for card in tutecars.parse_listing_cards(results(), LIST_URL)]
    assert names == [
        "Renault Kangoo Confort",
        "Volkswagen Vento Comfortline",
        "Citroën C4 X",
        "Volkswagen FOX 1.6 Trendline",
        "Honda HRV EXL",
    ]


def test_card_fields():
    cards = tutecars.parse_listing_cards(results(), LIST_URL)
    assert cards[0] == {
        "name": "Renault Kangoo Confort",
        "brand": "Renault",
        "model": "Kangoo",
        "link": "https://tutecars.com.ar/auto/Renault-Kangoo-Confort-2013",
        "year": 2013,
        "km": 158652,
        "transmission": "Manual",
        "price": 15800000,
    }
    # A dollar price is kept, and "Automatic" uses the shared word
    assert (cards[1]["price"], cards[1]["transmission"]) == (16500, "Automatico")
    assert [card["model"] for card in cards[3:]] == ["Fox", "HR-V"]


def test_a_price_in_another_currency_is_left_out_of_the_card():
    cards = tutecars.parse_listing_cards(results(ANSWER.replace('"currency":"USD"', '"currency":"EUR"')), LIST_URL)
    assert cards[1]["price"] is None


def test_unpublished_cars_and_motorcycle_brands_are_left_out():
    base = {"model": "X", "vehicleType": "sedan", "published": True}
    cars = [
        {**base, "id": "hidden", "brand": "Ford", "published": False},
        {**base, "id": "yamaha", "brand": "Yamaha"},
    ]
    assert tutecars.parse_listing_cards(json.dumps({"cars": cars}), LIST_URL) == []


def test_agent_contact_data_is_dropped():
    answer = '1:{"cars":[{"id":"a","agentName":"Someone","agentPhoneNumber":"123"}],"hasMore":false}'
    assert json.loads(results(answer)) == {"cars": [{"id": "a"}], "hasMore": False}


def test_cars_beyond_what_the_page_loads_fail_the_site_after_the_first_ones():
    answer = results(ANSWER.replace('"hasMore":false', '"hasMore":true'))
    first = list_listings(LIST_URL, fetch_html=lambda _url: answer)
    assert len(first["listings"]) == 5
    second = list_listings(first["next_page_url"])
    assert "more cars than its results page loads" in second["error"]


def test_answer_without_cars_is_an_error():
    with pytest.raises(ValueError):
        results('1:"$undefined"')


def test_search_with_no_cars_is_an_empty_list():
    answer = results('1:{"cars":[],"hasMore":false}')
    result = list_listings(LIST_URL, fetch_html=lambda _url: answer)
    assert result == {"supported": True, "url_used": LIST_URL, "listings": [], "next_page_url": None}


def test_car_page_gives_the_car_of_the_url():
    assert tutecars.parse_listing_details(DETAIL, VENTO_URL) == {
        "name": "Volkswagen Vento Comfortline",
        "brand": "Volkswagen",
        "model": "Vento",
        "year": 2019,
        "km": 198315,
        "price_original": 16500,
        "currency_original": "USD",
        "transmission": "Automatico",
        "color": None,
        "characteristics": "Comfortline, 1.4 TSI, Nafta",
        "link": VENTO_URL,
    }
    other = tutecars.parse_listing_details(DETAIL, "https://tutecars.com.ar/auto/Audi-A3-SPORTBACK-2014")
    assert (other["brand"], other["year"]) == ("Audi", 2014)


def test_car_without_price_has_no_currency():
    listing = tutecars.parse_listing_details(car_page(price=None), "https://tutecars.com.ar/auto/A-B-2020")
    assert (listing["price_original"], listing["currency_original"]) == (None, None)


@pytest.mark.parametrize("fields", [{"vehicleType": "motorcycle"}, {"published": False}])
def test_car_page_that_is_not_a_listed_car_is_gone(fields):
    page = car_page(**fields)
    result = get_listing_details(["https://tutecars.com.ar/auto/A-B-2020"], fetch_html=lambda _url: page)
    assert result["results"][0]["error"].startswith("ListingGone: Listing not available")
    assert result["results"][0]["gone"] is True


def test_car_page_without_the_car_of_the_url_is_a_read_error():
    page = car_page(id="other")
    result = get_listing_details(["https://tutecars.com.ar/auto/A-B-2020"], fetch_html=lambda _url: page)
    assert result["results"][0]["error"].startswith("ValueError")
    assert "gone" not in result["results"][0]


def test_car_page_is_read_with_a_plain_get():
    requested: list[str] = []
    tutecars.fetch(VENTO_URL, get=lambda url: requested.append(url) or DETAIL)
    assert requested == [VENTO_URL]


def test_get_retries_a_transient_error_once():
    answers = [(503, b""), (200, b"ok")]
    assert tutecars._get(VENTO_URL, send=lambda _url: answers.pop(0), sleep=lambda _s: None) == "ok"


def test_get_does_not_retry_a_missing_car():
    answers = [(404, b"")]
    with pytest.raises(RuntimeError, match="HTTP 404"):
        tutecars._get(VENTO_URL, send=lambda _url: answers.pop(0), sleep=lambda _s: None)


def fake_browser(*posts: tuple[int, str]):
    """A browser whose page gets these answers to its POSTs to the results page."""

    def browse(url, *, page_setup, page_action, **_options):
        handlers = []

        def add_route(matches, handler):
            assert matches(url) and not matches(VENTO_URL)
            handlers.append(handler)

        page = SimpleNamespace(route=add_route, wait_for_timeout=lambda _ms: None)
        page_setup(page)
        for status, body in posts:
            response = SimpleNamespace(status=status, text=lambda body=body: body)
            handlers[0](SimpleNamespace(request=SimpleNamespace(method="POST"),
                                        fetch=lambda response=response: response,
                                        fulfill=lambda **_kwargs: None))
        page_action(page)

    return browse


def test_render_returns_the_answer_with_the_cars():
    browse = fake_browser((200, '1:"$undefined"'), (200, ANSWER))
    assert tutecars._render(tutecars.ALL_CARS_URL, browse=browse) == ANSWER


def test_render_opens_the_page_again_when_the_cars_do_not_arrive():
    loads = [fake_browser((200, '1:"$undefined"')), fake_browser((200, ANSWER))]
    browse = lambda url, **options: loads.pop(0)(url, **options)
    assert tutecars._render(tutecars.ALL_CARS_URL, browse=browse) == ANSWER


def test_render_gives_up_after_two_loads():
    loads: list[tuple[int, int]] = []

    def browse(url, **options):
        loads.append((options["timeout"], options["retries"]))
        fake_browser((500, ""))(url, **options)

    with pytest.raises(RuntimeError, match="did not load its cars"):
        tutecars._render(tutecars.ALL_CARS_URL, browse=browse)
    assert loads == [(20_000, 1)] * 2

import json
import sys
import threading
import time
from pathlib import Path

import pytest

import cars_cli
from cars_extractors import (
    autocity, autonorte, autopremium, avec, caballito, carone, giroautomotor, grupoquijada, kansai, kavak,
    sanblas, tutecars,
)
from cars_extractors.registry import get_link_adapter
from cars_extractors.service import get_listing_details, list_listings, site_info

FIXTURES = Path(__file__).parent / "fixtures"
LIST_URL = "https://www.kavak.com/ar/usados"
DETAIL_URL = "https://www.kavak.com/ar/venta/ford-ka-15_se-hatchback-2017?id=562256"


def fake_fetch(pages: dict[str, str]):
    def fetch(url: str) -> str:
        if url not in pages:
            raise RuntimeError("HTTP 404")
        return pages[url]

    return fetch


def test_unsupported_site_is_reported_without_fetching():
    result = list_listings("https://www.example.com/cars", fetch_html=fake_fetch({}))
    assert result["supported"] is False


def test_list_adds_card_currency():
    html = (FIXTURES / "kavak_list.html").read_text()
    result = list_listings(LIST_URL, fetch_html=fake_fetch({LIST_URL: html}))
    assert result["supported"] is True
    assert result["listings"]
    assert all(card["currency"] == "ARS" for card in result["listings"])


def test_home_page_uses_results_page():
    html = (FIXTURES / "kavak_list.html").read_text()
    result = list_listings("https://www.kavak.com/ar", fetch_html=fake_fetch({LIST_URL: html}))
    assert result["url_used"] == LIST_URL


def test_fetch_error_is_returned_as_data():
    result = list_listings(LIST_URL, fetch_html=fake_fetch({}))
    assert result == {"supported": True, "error": "RuntimeError: HTTP 404"}


def test_one_failing_detail_does_not_fail_the_batch():
    html = (FIXTURES / "kavak_detail.html").read_text()
    missing = "https://www.kavak.com/ar/venta/missing?id=1"
    result = get_listing_details([DETAIL_URL, missing], fetch_html=fake_fetch({DETAIL_URL: html}))
    ok, failed = result["results"]
    assert ok["listing"]["year"] == 2018
    assert failed == {"url": missing, "error": "RuntimeError: HTTP 404", "gone": True}


@pytest.mark.parametrize("failure", [RuntimeError("HTTP 429"), RuntimeError("HTTP 500"), TimeoutError("timed out")])
def test_a_detail_that_cannot_be_read_is_not_gone(failure):
    def fetch(url: str) -> str:
        raise failure

    result = get_listing_details([DETAIL_URL], fetch_html=fetch)
    assert "gone" not in result["results"][0]


def test_a_page_the_parser_does_not_understand_is_not_gone():
    result = get_listing_details([DETAIL_URL], fetch_html=lambda _url: "<html></html>")
    assert result["results"][0]["error"].startswith("ValueError: No Car data")
    assert "gone" not in result["results"][0]


def test_a_reserved_car_is_gone():
    result = get_listing_details([DETAIL_URL], fetch_html=lambda _url: "<p>Este auto está reservado</p>")
    assert result["results"][0]["gone"] is True


@pytest.mark.parametrize("url, page", [
    # CarOne answers an empty list for a car out of stock
    ("https://carone.com.ar/comprar/usados/x", '{"products": {"page_info": {}, "items": []}}'),
    # Autonorte answers 200 with an empty car
    ("https://autonortepilar.com.ar/vehiculos/x", "<script>$_TSR.router={vehiculo:null}</script>"),
    ("https://grupoquijada.com.ar/usados/x", '{"data": {"id": "x", "published": false}}'),
])
def test_a_car_the_site_says_it_does_not_offer_is_gone(url, page):
    result = get_listing_details([url], fetch_html=lambda _url: page)
    assert result["results"][0]["gone"] is True


@pytest.mark.parametrize("url, page", [
    ("https://carone.com.ar/comprar/usados/x", "{}"),
    ("https://autonortepilar.com.ar/vehiculos/x", "<html></html>"),
    ("https://grupoquijada.com.ar/usados/x", '{"data": {"id": "x"}}'),
    ("https://autocity.com.ar/catalogo/usados/m-ford/m-ka/x/", "<html></html>"),
])
def test_an_answer_with_another_shape_is_not_gone(url, page):
    result = get_listing_details([url], fetch_html=lambda _url: page)
    assert "error" in result["results"][0]
    assert "gone" not in result["results"][0]


def test_a_404_of_the_carone_api_is_not_a_missing_car():
    result = get_listing_details(["https://carone.com.ar/comprar/usados/x"], fetch_html=fake_fetch({}))
    assert result["results"][0] == {"url": "https://carone.com.ar/comprar/usados/x", "error": "RuntimeError: HTTP 404"}


def test_details_batch_limit():
    result = get_listing_details([DETAIL_URL] * 11, fetch_html=fake_fetch({}))
    assert "at most 10" in result["error"]


class ConcurrencyProbe:
    """A fake fetch that records how many requests are in flight at once. The
    first `together` requests wait for each other, so reading them one by one
    fails. Later URLs answer sooner, so they finish out of order."""

    def __init__(self, urls: list[str], together: int):
        self.urls = urls
        self.barrier = threading.Barrier(together, timeout=5)
        self.lock = threading.Lock()
        self.active = 0
        self.peak = 0
        self.requested: list[str] = []
        self.finished: list[str] = []

    def __call__(self, url: str) -> str:
        with self.lock:
            self.requested.append(url)
            self.active += 1
            self.peak = max(self.peak, self.active)
        try:
            self.barrier.wait()
            time.sleep(0.01 * (len(self.urls) - self.urls.index(url)))
        finally:
            with self.lock:
                self.active -= 1
                self.finished.append(url)
        raise RuntimeError(f"HTTP 500 {url}")


def test_a_batch_is_read_in_parallel_up_to_the_adapter_limit_and_keeps_its_order():
    urls = [f"https://carone.com.ar/comprar/usados/car-{n}" for n in range(6)]
    probe = ConcurrencyProbe(urls, together=carone.DETAILS_CONCURRENCY)

    results = get_listing_details(urls, fetch_html=probe)["results"]

    assert probe.peak == carone.DETAILS_CONCURRENCY
    assert probe.finished != urls
    assert [r["url"] for r in results] == urls
    assert [r["error"] for r in results] == [f"RuntimeError: HTTP 500 {url}" for url in urls]


def test_a_site_without_a_concurrency_limit_is_read_one_link_at_a_time():
    urls = [f"https://www.kavak.com/ar/venta/car-{n}" for n in range(4)]
    probe = ConcurrencyProbe(urls, together=1)

    results = get_listing_details(urls, fetch_html=probe)["results"]

    assert probe.peak == 1
    assert probe.requested == urls
    assert [r["url"] for r in results] == urls


# Only a site whose robots.txt asks for no `Crawl-delay` is read in parallel
@pytest.mark.parametrize("adapter, concurrency", [
    (kavak, 1),
    (grupoquijada, 1),
    (avec, 1),
    (carone, 3),
    (autopremium, 3),
    (autocity, 3),
    (autonorte, 3),
    (tutecars, 3),
    (sanblas, 3),
])
def test_the_details_concurrency_of_every_site(adapter, concurrency):
    assert getattr(adapter, "DETAILS_CONCURRENCY", 1) == concurrency


@pytest.mark.parametrize("foreign", [
    "https://example.com/ar/venta/ford-ka?id=1",
    "http://169.254.169.254/ar/venta/ford-ka",
    "http://www.kavak.com/ar/venta/ford-ka?id=1",
    "https://www.kavak.com:8443/ar/venta/ford-ka",
    "https://user@www.kavak.com/ar/venta/ford-ka",
    # urlparse reads the host after "@", a browser reads "\" as "/" and goes to example.com
    "https://example.com\\@www.kavak.com/ar/venta/ford-ka",
    "https://www.kavak.com/mx/venta/ford-ka",
    "https://[broken/ar/venta/ford-ka",
])
@pytest.mark.parametrize("foreign_first", [False, True])
def test_a_url_of_another_site_in_a_batch_is_an_error_and_is_not_requested(foreign, foreign_first):
    html = (FIXTURES / "kavak_detail.html").read_text()
    requested: list[str] = []

    def fetch(url: str) -> str:
        requested.append(url)
        return html

    urls = [foreign, DETAIL_URL] if foreign_first else [DETAIL_URL, foreign]
    results = {r["url"]: r for r in get_listing_details(urls, fetch_html=fetch)["results"]}

    assert requested == [DETAIL_URL]
    assert results[DETAIL_URL]["listing"]["year"] == 2018
    assert results[foreign] == {"url": foreign, "error": "ValueError: Not a URL of the kavak site"}


def test_a_batch_is_read_with_the_site_of_its_first_valid_url():
    html = (FIXTURES / "kavak_detail.html").read_text()
    other = "https://carone.com.ar/comprar/usados/x"
    result = get_listing_details([DETAIL_URL, other], fetch_html=fake_fetch({DETAIL_URL: html, other: html}))
    assert result["results"][1] == {"url": other, "error": "ValueError: Not a URL of the kavak site"}


def test_a_batch_without_any_url_of_a_site_is_unsupported_without_fetching():
    requested: list[str] = []
    result = get_listing_details(["https://example.com/a", "http://www.kavak.com/ar/venta/x"], fetch_html=requested.append)
    assert result["supported"] is False
    assert requested == []


@pytest.mark.parametrize("adapter, fixture", [
    (kavak, "kavak_list.html"),
    (carone, "carone_list.json"),
    (grupoquijada, "asofix_list.json"),
    (avec, "avec_list.json"),
    (autocity, "autocity_list.html"),
    (autonorte, "autonorte_list.html"),
    (tutecars, "tutecars_list.txt"),
    (kansai, "kansai_list.json"),
    (giroautomotor, "giroautomotor_brand.html"),
    (sanblas, "sanblas_list.json"),
    (caballito, "caballito_list.json"),
    (autopremium, "autopremium_list.html"),
])
def test_the_card_links_of_every_site_are_kept(adapter, fixture):
    text = (FIXTURES / fixture).read_text()
    if adapter is tutecars:  # its cards come from the answer the page gets, as `fetch` returns them
        text = tutecars.fetch(tutecars.START_URL, render=lambda _url: text)
    # Giro Automotor starts at its sitemap: the cards are on the page of a brand
    url = f"https://{giroautomotor.HOSTNAME}/marca/chevrolet" if adapter is giroautomotor else adapter.START_URL
    cards = adapter.parse_listing_cards(text, url)
    assert cards
    result = list_listings(url, fetch_html=lambda _url: text)
    assert [card["link"] for card in result["listings"]] == [card["link"] for card in cards]


@pytest.mark.parametrize("adapter, fixture, url", [
    (kavak, "kavak_detail.html", DETAIL_URL),
    (carone, "carone_detail.json", "https://carone.com.ar/comprar/usados/renault-logan-ii-1-6-16v-life"),
    (grupoquijada, "asofix_detail.json", "https://grupoquijada.com.ar/usados/x"),
    (avec, "avec_detail.html", "https://avec.com.ar/usados/x"),
    (autocity, "autocity_detail.html", "https://autocity.com.ar/catalogo/usados/m-fiat/m-palio/1-6-essence-5p-l12/"),
    (autonorte, "autonorte_detail.html", "https://autonortepilar.com.ar/vehiculos/mercedes-benz-ml-2016-36fe2f17"),
    (tutecars, "tutecars_detail.html", "https://tutecars.com.ar/auto/Volkswagen-Vento-Comfortline-2019"),
    (kansai, "kansai_detail.json", "https://www.kansai.com.ar/usado/3076"),
    (giroautomotor, "giroautomotor_detail.html", "https://www.giroautomotor.com/auto/ford-fiesta-kd-se-1-6-16v-2015-152"),
    (sanblas, "sanblas_detail.json", "https://www.sanblasauto.com.ar/conocelo.html?id=195"),
    (caballito, "caballito_detail.json", "https://www.caballitoautomotores.com/producto/honda-fit-1-4-2/"),
    (autopremium, "autopremium_detail.html",
     "https://autopremium.com.ar/Ficha/MLA4240628954/alfa-romeo-giulia-2.0-280cv-veloce"),
])
def test_the_detail_link_of_every_site_is_kept(adapter, fixture, url):
    text = (FIXTURES / fixture).read_text()
    if adapter is avec:  # `fetch` turns the car page into the JSON the parser reads
        text = avec.SITE.fetch(url, get=lambda _url: text)
    link = adapter.parse_listing_details(text, url)["link"]
    assert get_link_adapter(link) is adapter
    result = get_listing_details([url], fetch_html=lambda _url: text)
    assert result["results"][0]["listing"]["link"] == link


FOREIGN_LINKS = [
    "https://example.com/ar/venta/ford-ka",
    "javascript:alert(1)",
    "http://www.kavak.com/ar/venta/ford-ka",
    "",
]


@pytest.mark.parametrize("foreign", FOREIGN_LINKS)
def test_a_detail_link_outside_the_site_is_replaced_by_the_requested_url(monkeypatch, foreign):
    monkeypatch.setattr(kavak, "parse_listing_details", lambda _text, _url: {"name": "Ka", "link": foreign})
    result = get_listing_details([DETAIL_URL], fetch_html=lambda _url: "")
    assert result["results"][0] == {"url": DETAIL_URL, "listing": {"name": "Ka", "link": DETAIL_URL}}


@pytest.mark.parametrize("foreign", FOREIGN_LINKS)
def test_a_card_with_a_link_outside_the_site_is_dropped(monkeypatch, foreign):
    cards = [{"name": "Foreign", "link": foreign}, {"name": "Ka", "link": DETAIL_URL}]
    monkeypatch.setattr(kavak, "parse_listing_cards", lambda _text, _url: cards)
    monkeypatch.setattr(kavak, "next_page_url", lambda _text, _url: None)
    result = list_listings(LIST_URL, fetch_html=lambda _url: "")
    assert [card["link"] for card in result["listings"]] == [DETAIL_URL]


def test_a_page_with_only_links_outside_the_site_is_an_error(monkeypatch):
    cards = [{"name": "Foreign", "link": link} for link in FOREIGN_LINKS]
    monkeypatch.setattr(kavak, "parse_listing_cards", lambda _text, _url: cards)
    result = list_listings(LIST_URL, fetch_html=lambda _url: "")
    assert "listings" not in result
    assert result["error"].startswith("ValueError: No listing card links to the kavak site")


def test_cli_prints_only_json(monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["cars_cli.py", "list", "https://www.example.com/cars"])
    cars_cli.main()
    assert json.loads(capsys.readouterr().out)["supported"] is False


def test_cli_usage_error():
    assert "Usage" in cars_cli.run(["unknown"])["error"]


def test_site_info():
    assert site_info("https://carone.com.ar/comprar") == {"supported": True, "currency": "ARS"}
    assert site_info("https://www.example.com")["supported"] is False


def test_list_applies_filters_to_the_url():
    html = (FIXTURES / "kavak_list.html").read_text()
    requested: list[str] = []

    def fetch(url: str) -> str:
        requested.append(url)
        return html

    list_listings("https://www.kavak.com/ar", {"max_km": 100000, "transmission": "manual"}, fetch_html=fetch)
    assert requested == [f"{LIST_URL}?max_km=100000&transmission=manual"]


def test_cli_list_with_filters(monkeypatch):
    calls = []
    monkeypatch.setattr(cars_cli, "list_listings", lambda url, filters: calls.append((url, filters)) or {})
    cars_cli.run(["list", "https://a.com", '{"max_km": 1}'])
    cars_cli.run(["list", "https://a.com"])
    assert calls == [("https://a.com", {"max_km": 1}), ("https://a.com", None)]


def test_sites_lists_every_adapter_with_its_start_url():
    from cars_extractors.service import list_sites

    assert list_sites() == {
        "sites": [
            {"id": "kavak", "start_url": "https://www.kavak.com/ar/usados", "currency": "ARS"},
            {"id": "carone", "start_url": "https://carone.com.ar/comprar?carOptions=usados", "currency": "ARS"},
            {"id": "grupoquijada", "start_url": "https://grupoquijada.com.ar/usados", "currency": "ARS"},
            {"id": "avec", "start_url": "https://avec.com.ar/usados", "currency": "ARS"},
            {"id": "autocity", "start_url": "https://autocity.com.ar/catalogo/usados/", "currency": "ARS"},
            {"id": "autonorte", "start_url": "https://autonortepilar.com.ar/vehiculos", "currency": "ARS"},
            {"id": "tutecars", "start_url": "https://tutecars.com.ar/buscar", "currency": "ARS"},
            {"id": "kansai", "start_url": "https://www.kansai.com.ar/usados", "currency": "ARS"},
            {"id": "giroautomotor", "start_url": "https://www.giroautomotor.com/sitemap.xml", "currency": "ARS"},
            {"id": "sanblas", "start_url": "https://www.sanblasauto.com.ar/usados.html", "currency": "ARS"},
            {"id": "caballito", "start_url": "https://www.caballitoautomotores.com/usados/", "currency": "ARS"},
            {"id": "autopremium", "start_url": "https://autopremium.com.ar/vehiculos.php", "currency": "USD"},
        ]
    }


def test_cli_sites_command():
    assert cars_cli.run(["sites"])["sites"][0]["id"] == "kavak"


def test_page_that_is_not_a_results_page_is_an_error():
    result = list_listings(LIST_URL, fetch_html=fake_fetch({LIST_URL: "<html></html>"}))
    assert result["error"].startswith("ValueError: No listing cards found")


def test_search_with_no_results_is_an_empty_list():
    html = (FIXTURES / "kavak_list_empty.html").read_text()
    url = f"{LIST_URL}?maker=ferrari"
    result = list_listings(LIST_URL, {"brand": "Ferrari"}, fetch_html=fake_fetch({url: html}))
    assert result == {"supported": True, "url_used": url, "listings": [], "next_page_url": None}


def test_page_with_only_reserved_cars_is_an_empty_list():
    html = '<a data-testid="card-product-1" href="/ar/venta/ford-ka"><span>Reservado</span></a>'
    result = list_listings(LIST_URL, fetch_html=fake_fetch({LIST_URL: html}))
    assert result["listings"] == []


def test_empty_state_outside_the_results_area_is_not_a_results_page():
    html = '<article class="empty-state_empty-state__abc12"></article>'
    result = list_listings(LIST_URL, fetch_html=fake_fetch({LIST_URL: html}))
    assert result["error"].startswith("ValueError: No listing cards found")

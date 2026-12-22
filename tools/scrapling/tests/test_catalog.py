import json

import pytest

from cars_extractors.catalog import (
    CATALOG_PATH,
    canonical_brand,
    canonical_model,
    model_from_slug,
    slugify,
    split_brand_model,
)


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("Volkswagen", "Volkswagen"),
        ("VW", "Volkswagen"),
        ("  volkswagen ", "Volkswagen"),
        ("Citroen", "Citroën"),
        ("CITROËN", "Citroën"),
        ("Mercedes Benz", "Mercedes-Benz"),
        ("Ds Automobiles", "DS"),
        ("Bmw", "BMW"),
    ],
)
def test_canonical_brand(raw, expected):
    assert canonical_brand(raw) == expected


def test_unknown_brand_is_left_as_read():
    assert canonical_brand("Lada") == "Lada"
    assert canonical_brand(None) is None
    assert canonical_brand("  ") is None


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("Gol Trend", "Gol"),
        ("gol", "Gol"),
        ("Focus III", "Focus"),
        ("EcoSport", "EcoSport"),
        ("Ecosport 1.6", "EcoSport"),
        ("T-Cross", "T-Cross"),
    ],
)
def test_canonical_model_uses_the_model_that_starts_the_text(raw, expected):
    brand = "Volkswagen" if expected in ("Gol", "T-Cross") else "Ford"
    assert canonical_model(brand, raw) == expected


def test_model_prefix_must_end_at_a_word_boundary():
    # "Gold" is not a "Gol"
    assert canonical_model("Volkswagen", "Gold") == "Gold"


@pytest.mark.parametrize(
    "brand, raw, expected",
    [
        ("Renault", "Clio Mio", "Clio"),
        ("Nissan", "March", "March"),
        ("Peugeot", "308", "308"),
        # The longest name wins over the one it starts with
        ("Volkswagen", "Golf 7", "Golf"),
        ("Citroën", "C3 AIRCROSS", "C3 Aircross"),
        ("Citroën", "C 4 lounge", "C4 Lounge"),
        ("Toyota", "Corolla Cross", "Corolla Cross"),
        ("Renault", "DUSTER OROCH", "Oroch"),
        # Versions the sites list apart
        ("Renault", "Stepway", "Sandero"),
        ("Renault", "Sandero Stepway", "Sandero"),
        ("Volkswagen", "CrossFox", "Fox"),
        # Other spellings
        ("Honda", "Crv", "CR-V"),
        ("Nissan", "X- Trail", "X-Trail"),
        ("Toyota", "Ch-r", "C-HR"),
        ("Ford", "Bronco", "Bronco Sport"),
        ("Citroën", "C-Elysée", "C-Elysée"),
        # Brands added with the sites' own spellings
        ("BMW", "X 1", "X1"),
        ("BMW", "Serie 1 118i", "Serie 1"),
        ("Audi", "A3 Sportback", "A3"),
        ("Volvo", "XC 40", "XC40"),
        ("DS", "Ds 7 Crossback", "DS7"),
        ("Mercedes-Benz", "Glc 300", "GLC"),
        ("Chery", "Tiggo 7 Pro", "Tiggo"),
        ("BAIC", "X 55", "X55"),
        ("Mercedes-Benz", "Clase A 250", "A"),
        ("Audi", "A1 Sportback", "A1"),
        ("Alfa Romeo", "166 2.5 V6", "166"),
        ("BYD", "Yuan Pro 2024", "Yuan Pro"),
        ("Dodge", "Ram 1500", "Ram"),
    ],
)
def test_canonical_model_of_the_names_the_sites_use(brand, raw, expected):
    assert canonical_model(brand, raw) == expected


@pytest.mark.parametrize("model", ["CB300F", "CB 125F", "V-Men"])
def test_motorcycle_models_are_not_in_the_catalog(model):
    assert canonical_model("Honda", model) == model


def test_unknown_model_or_brand_is_left_as_read():
    assert canonical_model("Ford", "Mustang") == "Mustang"
    assert canonical_model(None, "Ka") == "Ka"
    assert canonical_model("Ford", None) is None


def test_model_is_looked_up_only_under_its_brand():
    assert canonical_model("Fiat", "Ka") == "Ka"  # Fiat has no Ka: stays as read


def test_split_brand_model_from_a_title():
    assert split_brand_model("Ford Focus III") == ("Ford", "Focus")
    assert split_brand_model("VW Gol Trend") == ("Volkswagen", "Gol")
    assert split_brand_model("Citroën C3 Aircross") == ("Citroën", "C3 Aircross")
    assert split_brand_model("Lada Niva") == (None, None)


@pytest.mark.parametrize(
    "brand, raw, expected",
    [
        ("Mercedes-Benz", "C250", "C"),
        ("Mercedes-Benz", "C 250", "C"),
        ("Mercedes-Benz", "C200K Kompressor", "C"),
        ("Mercedes-Benz", "A200", "A"),
        ("Mercedes-Benz", "B200", "B"),
        ("Mercedes-Benz", "GLC300", "GLC"),
        ("Mercedes-Benz", "ML350", "ML"),
        ("Mercedes-Benz", "C63", "C"),
        ("Mercedes-Benz", "A45", "A"),
        ("Mercedes-Benz", "GLC43", "GLC"),
        ("BMW", "118i", "Serie 1"),
        ("BMW", "120", "Serie 1"),
        ("BMW", "116d Urban", "Serie 1"),
    ],
)
def test_canonical_model_of_a_version(brand, raw, expected):
    assert canonical_model(brand, raw) == expected


@pytest.mark.parametrize(
    "brand, raw",
    [
        ("Mercedes-Benz", "CLA200"),
        ("Mercedes-Benz", "C2500"),
        ("Mercedes-Benz", "C4"),
        ("BMW", "320i"),
        ("BMW", "1200"),
    ],
)
def test_version_pattern_does_not_take_other_models(brand, raw):
    assert canonical_model(brand, raw) == raw


@pytest.mark.parametrize(
    "brand, name, expected",
    [
        (brand["name"], name, model["name"])
        for brand in json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["brands"]
        for model in brand["models"]
        for name in [model["name"], *model["aliases"]]
    ],
)
def test_every_name_in_the_catalog_gives_its_model(brand, name, expected):
    assert canonical_model(brand, name) == expected


def test_versions_are_recognized_in_titles_and_url_slugs():
    assert split_brand_model("Mercedes Benz A200 Urban") == ("Mercedes-Benz", "A")
    assert model_from_slug("Mercedes-Benz", "c250-avantgarde") == "C"
    assert model_from_slug("BMW", "118i") == "Serie 1"


def test_slugify():
    assert slugify("Citroën") == "citroen"
    assert slugify("T-Cross") == "t-cross"
    assert slugify("Gol Trend") == "gol-trend"

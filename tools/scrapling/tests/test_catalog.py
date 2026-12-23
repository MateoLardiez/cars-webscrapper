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


@pytest.mark.parametrize(
    "title, expected",
    [
        ("Bmw Serie 2 2.0 220i Sport Lci 184cv", ("BMW", "Serie 2")),
        ("Bmw Serie 3 2.0 320i Sedan Executive", ("BMW", "Serie 3")),
        ("BMW 330 I SEDAN SPORTLINE", ("BMW", "Serie 3")),
        ("Bmw 120i Cabriolet", ("BMW", "Serie 1")),
        ("Bmw Serie 4 2.0 430i Coupe Lci Msport", ("BMW", "Serie 4")),
        ("Bmw Serie M 3.0 M4 Coupe Competition Xdrive", ("BMW", "Serie M")),
        ("Bmw X2 2.0 Sdrive20i Msportx", ("BMW", "X2")),
        ("Bmw X4 2.0 Xdrive 20i 184cv", ("BMW", "X4")),
        ("Bmw X6m Serie M X6 M 4.4l V8", ("BMW", "X6")),
        ("Bmw Z4 2.0 30i Sdrive Msport", ("BMW", "Z4")),
        ("Audi Q5 2.0 Tfsi Stronic 252cv", ("Audi", "Q5")),
        ("Audi S4 3.0 V6 Fsi Quattro", ("Audi", "S4")),
        ("Ford Everest 2.3 Gtdi Ecoboost", ("Ford", "Everest")),
        ("Chevrolet Camaro 6.2 Coupe Ss V8", ("Chevrolet", "Camaro")),
        ("D.s. Ds4 1.6 Performance Line 215 At8", ("DS", "DS4")),
        ("D.s. Ds9 1.6 T Rivoli 215 At8", ("DS", "DS9")),
        ("Byd Dolphin Mini Gl", ("BYD", "Dolphin Mini")),
        ("Kia Rio 1.4 Ex 109cv 4at", ("Kia", "Rio")),
        ("Subaru Xv 2.0 Dynamic Awd Cvt", ("Subaru", "XV")),
        ("Foton Tunland 2.8 4x4 Manual", ("Foton", "Tunland")),
        ("Alfa Romeo Giulietta DISTINTICTIVE", ("Alfa Romeo", "Giulietta")),
        ("Lexus NX 300 F-SPORT", ("Lexus", "NX")),
        ("Mercedez Benz Eqa 350 4matic 2023", ("Mercedes-Benz", "EQA")),
        ("Gwm Haval H6 2.0 T 2wd G3 7dct", ("GWM", "Haval H6")),
        ("Ram Ram 1500", ("Ram", "1500")),
    ],
)
def test_split_brand_model_of_the_titles_the_sites_publish(title, expected):
    assert split_brand_model(title) == expected


# Names that start like another model of the same brand
@pytest.mark.parametrize(
    "brand, raw, expected",
    [
        ("Ford", "Mustang 5.0 V8 Mach-1", "Mustang"),
        ("Ford", "Mustang Mach-e 0.0 Gt Performance", "Mustang Mach-E"),
        ("Land Rover", "Range Rover 4.2 Vogue V8 Sc", "Range Rover"),
        ("Land Rover", "Range Rover Sport 3.0 V6 Hse", "Range Rover Sport"),
        ("Land Rover", "Range Rover Evoque 2.0", "Range Rover Evoque"),
        ("Land Rover", "Evoque P300", "Range Rover Evoque"),
        ("Mercedes-Benz", "Clase Gl 4.7 Gl500", "GL"),
        ("Mercedes-Benz", "Clase Gla 2.0 Gla250", "GLA"),
        ("Mercedes-Benz", "Clase Glb 2.0 Glb250", "GLB"),
        ("Mercedes-Benz", "Clase Glc 2.0 Glc300", "GLC"),
        ("Mercedes-Benz", "Clase Gle 3.0 Gle450", "GLE"),
        ("Mercedes-Benz", "Gt 4.0 S Amg", "GT"),
        ("Mercedes-Benz", "Sl 350 At", "SL"),
        ("Mercedes-Benz", "Slk 350 Roadster", "SLK"),
        ("Mercedes-Benz", "E400 Coupe", "E"),
        ("Suzuki", "Vitara Gl 1.6", "Vitara"),
        ("Suzuki", "Grand Vitara MT", "Grand Vitara"),
    ],
)
def test_canonical_model_tells_apart_similar_names(brand, raw, expected):
    assert canonical_model(brand, raw) == expected


def test_unknown_model_or_brand_is_left_as_read():
    assert canonical_model("Ford", "Pinto") == "Pinto"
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
        ("BMW", "220i Sport", "Serie 2"),
        ("BMW", "M235i", "Serie 2"),
        ("BMW", "320i Sedan", "Serie 3"),
        ("BMW", "330i", "Serie 3"),
        ("BMW", "M340i", "Serie 3"),
        ("BMW", "430i", "Serie 4"),
        ("BMW", "M440i", "Serie 4"),
        ("BMW", "M4 Coupe", "Serie M"),
        ("Mercedes-Benz", "E 350", "E"),
        ("Mercedes-Benz", "EQA250", "EQA"),
        ("Mercedes-Benz", "GL500", "GL"),
        ("Mercedes-Benz", "GLA250", "GLA"),
        ("Mercedes-Benz", "GLB250", "GLB"),
        ("Mercedes-Benz", "GLE450", "GLE"),
        ("Mercedes-Benz", "GT63", "GT"),
        ("Mercedes-Benz", "SL350", "SL"),
        ("Mercedes-Benz", "SLK350", "SLK"),
        ("Lexus", "NX300h", "NX"),
        ("Lexus", "RC350", "RC"),
        # Hybrid, electric, all-wheel drive and M Performance spellings
        ("BMW", "M140i", "Serie 1"),
        ("BMW", "225xe", "Serie 2"),
        ("BMW", "330e", "Serie 3"),
        ("BMW", "325is", "Serie 3"),
        ("BMW", "330xi", "Serie 3"),
        ("BMW", "430xd", "Serie 4"),
        ("Mercedes-Benz", "E300de", "E"),
        ("Mercedes-Benz", "GLE350de", "GLE"),
        ("Lexus", "NX200t", "NX"),
        ("Lexus", "RX350", "RX"),
        ("Lexus", "RX500h", "RX"),
        # Two-letter suffixes (diesel plus hybrid or electric) and BMW "Ci" coupes
        ("Mercedes-Benz", "C300de", "C"),
        ("Mercedes-Benz", "GLC300de", "GLC"),
        ("Mercedes-Benz", "A220d", "A"),
        ("Mercedes-Benz", "ML350de", "ML"),
        ("BMW", "330Ci", "Serie 3"),
        ("BMW", "325Ci", "Serie 3"),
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
        ("BMW", "520i"),
        ("BMW", "1200"),
        ("BMW", "3200"),
        ("Mercedes-Benz", "C2500de"),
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

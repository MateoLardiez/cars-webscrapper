import pytest

from cars_extractors.transmission import transmission_kind


@pytest.mark.parametrize(
    "version, kind",
    [
        ("2.0 AT", "automatic"),
        ("1.4 TSI CVT", "automatic"),
        ("Tiptronic", "automatic"),
        ("Automática", "automatic"),
        ("1.6 MT", "manual"),
        ("Manual", "manual"),
        ("XEI", None),
        ("7A", None),
        ("", None),
        (None, None),
    ],
)
def test_names_the_kind_the_version_says(version, kind):
    assert transmission_kind(version) == kind

"""Number parsing for es-AR text. Never delegated to the LLM."""

import re
from typing import Any

_NUMBER = re.compile(r"\d[\d.]*(?:,\d+)?")
_MACHINE_NUMBER = re.compile(r"\d+(?:\.\d+)?")


def parse_es_ar_number(text: str | None) -> int | float | None:
    """Parse the first es-AR number in `text`.

    In es-AR the dot is the thousands separator and the comma is the decimal
    one: "146.000 km" -> 146000, "$ 12.140.000" -> 12140000, "1,5" -> 1.5.
    Returns None when there is no number.
    """
    if not text:
        return None
    match = _NUMBER.search(text)
    if match is None:
        return None
    raw = match.group(0).rstrip(".").replace(".", "").replace(",", ".")
    value = float(raw)
    return int(value) if value.is_integer() else value


def to_int(value: Any) -> int | None:
    """An int from a value whose text is a plain integer: "42" and 42 give 42,
    while "42 km" and 1.5 give None."""
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def whole_number(value: Any) -> int | None:
    """The int of a JSON number (not a string, not a bool). A float is truncated.
    None for anything else, text included."""
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def parse_machine_number(value: Any) -> int | float | None:
    """Parse a number written by a machine (JSON-LD, an API), where the dot is
    the decimal point: 146000, 146000.0 and "12500000.00" are all numbers.
    Returns None for anything else, including booleans and text in es-AR format.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        value = value.strip()
        if not _MACHINE_NUMBER.fullmatch(value):
            return None
        value = float(value)
    if not isinstance(value, (int, float)):
        return None
    return int(value) if float(value).is_integer() else value

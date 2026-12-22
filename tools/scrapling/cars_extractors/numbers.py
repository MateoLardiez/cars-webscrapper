"""Number parsing for es-AR text. Never delegated to the LLM."""

import re
from typing import Any

_NUMBER = re.compile(r"\d[\d.]*(?:,\d+)?")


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
    """An int from any value that is, or contains, a plain integer: "42" gives 42.
    None when the text is not a number."""
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def whole_number(value: Any) -> int | None:
    """The int of a JSON number (not a string, not a bool). A float is truncated.
    None for anything else, text included."""
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None

"""Transmission read from a version's name, for sites with no transmission field.

The adapter owns the label it writes ("Automático", "Automática"): this module
only says which kind the text names.
"""

import re
from typing import Literal

from .catalog import normalize

# "7A" is not here: on some SUVs it means seven seats
AUTOMATIC = re.compile(r"\b(?:\d?at|a/t|cvt|dsg|tiptronic|automatic[oa])\b")
MANUAL = re.compile(r"\b(?:\d?mt|m/t|manual)\b")


def transmission_kind(version: str | None) -> Literal["automatic", "manual"] | None:
    """The kind a version names, or None when it names neither."""
    text = normalize(version or "")
    if AUTOMATIC.search(text):
        return "automatic"
    return "manual" if MANUAL.search(text) else None

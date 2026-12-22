"""Text helpers shared by the site adapters. Each one returns None (or "" for
nodes) when there is no text, so a missing field is never an empty string."""

from typing import Any


def strip_text(value: Any) -> str | None:
    """The text without its outer spaces. Inner spaces are kept: "A  B" stays "A  B"."""
    return value.strip() if isinstance(value, str) and value.strip() else None


def collapse_text(value: Any) -> str | None:
    """The text with every run of spaces (and newlines) turned into one space."""
    return " ".join(value.split()) or None if isinstance(value, str) else None


def node_text(nodes: Any) -> str:
    """The text of the first Scrapling node, with single spaces. "" without nodes."""
    return " ".join(str(nodes[0].get_all_text()).split()) if nodes else ""

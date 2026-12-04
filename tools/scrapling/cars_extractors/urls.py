"""Checks on URLs read from a page or received from the caller, before they are
requested or saved."""

from urllib.parse import urlparse


def is_https_on(url: str, hostname: str) -> bool:
    """Whether the URL is https and its authority is exactly the host.

    The whole authority is compared, not `hostname`: user info, a port or a "\\"
    (which a browser reads as "/", unlike `urlparse`) are rejected."""
    try:
        parsed = urlparse(url)
    except ValueError:  # e.g. an unclosed "[" in the host
        return False
    return parsed.scheme == "https" and parsed.netloc.lower() == hostname

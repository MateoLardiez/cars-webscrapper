"""Site adapters, looked up by hostname. A site without adapter is unsupported."""

from types import ModuleType
from urllib.parse import urlparse

from . import autocity, autonorte, autopremium, avec, caballito, carone, giroautomotor, grupoquijada, kansai, kavak, sanblas, tutecars
from .urls import is_https_on

_ADAPTERS: dict[str, tuple[str, ModuleType]] = {
    kavak.HOSTNAME: (kavak.PATH_PREFIX, kavak),
    carone.HOSTNAME: (carone.PATH_PREFIX, carone),
    grupoquijada.HOSTNAME: (grupoquijada.PATH_PREFIX, grupoquijada),
    avec.HOSTNAME: (avec.PATH_PREFIX, avec),
    autocity.HOSTNAME: (autocity.PATH_PREFIX, autocity),
    autonorte.HOSTNAME: (autonorte.PATH_PREFIX, autonorte),
    tutecars.HOSTNAME: (tutecars.PATH_PREFIX, tutecars),
    kansai.HOSTNAME: (kansai.PATH_PREFIX, kansai),
    giroautomotor.HOSTNAME: (giroautomotor.PATH_PREFIX, giroautomotor),
    sanblas.HOSTNAME: (sanblas.PATH_PREFIX, sanblas),
    caballito.HOSTNAME: (caballito.PATH_PREFIX, caballito),
    autopremium.HOSTNAME: (autopremium.PATH_PREFIX, autopremium),
}


def get_adapter(url: str) -> ModuleType | None:
    parsed = urlparse(url)
    entry = _ADAPTERS.get((parsed.hostname or "").lower())
    if entry is None:
        return None
    prefix, module = entry
    path = parsed.path
    # A site whose car pages are not under the results path names the other prefixes
    prefixes = (prefix, *getattr(module, "EXTRA_PATH_PREFIXES", ()))
    return module if any(path == p or path.startswith(p + "/") for p in prefixes) else None


def get_link_adapter(url: str) -> ModuleType | None:
    """The adapter of a car link that is safe to request: as `get_adapter`, but
    only https on exactly the site's host."""
    # The host goes first: `get_adapter` raises on a URL that cannot be parsed
    if not any(is_https_on(url, hostname) for hostname in _ADAPTERS):
        return None
    return get_adapter(url)


# Limits of a slow site, read by the backend with the rest of its entry
_LIMIT_NAMES = {"max_pages": "MAX_PAGES", "details_batch": "DETAILS_BATCH"}


def list_sites() -> list[dict[str, str | int | None]]:
    """Every site a search can run on: the URL its search starts from, its card currency
    and, when the adapter sets them, its limits (pages of a search, cars per details call)."""
    return [
        {
            "id": module.SITE_ID,
            "start_url": module.START_URL,
            "currency": getattr(module, "CARD_CURRENCY", None),
            **{key: getattr(module, name) for key, name in _LIMIT_NAMES.items() if hasattr(module, name)},
        }
        for _, module in _ADAPTERS.values()
    ]

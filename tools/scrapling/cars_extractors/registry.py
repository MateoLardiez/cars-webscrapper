"""Site adapters, looked up by hostname. A site without adapter is unsupported."""

from types import ModuleType
from urllib.parse import urlparse

from . import autocity, autonorte, avec, carone, grupoquijada, kavak, tutecars

_ADAPTERS: dict[str, tuple[str, ModuleType]] = {
    kavak.HOSTNAME: (kavak.PATH_PREFIX, kavak),
    carone.HOSTNAME: (carone.PATH_PREFIX, carone),
    grupoquijada.HOSTNAME: (grupoquijada.PATH_PREFIX, grupoquijada),
    avec.HOSTNAME: (avec.PATH_PREFIX, avec),
    autocity.HOSTNAME: (autocity.PATH_PREFIX, autocity),
    autonorte.HOSTNAME: (autonorte.PATH_PREFIX, autonorte),
    tutecars.HOSTNAME: (tutecars.PATH_PREFIX, tutecars),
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


def list_sites() -> list[dict[str, str | None]]:
    """Every site a search can run on, with the URL its search starts from."""
    return [
        {"id": module.SITE_ID, "start_url": module.START_URL, "currency": getattr(module, "CARD_CURRENCY", None)}
        for _, module in _ADAPTERS.values()
    ]

"""Errors adapters raise, shared with the service."""


class ListingGone(ValueError):
    """The site says the car is not offered any more (sold, reserved, unpublished,
    removed). Raise it only on that evidence: any other error means the car could
    not be read, and the search retries and reports it."""

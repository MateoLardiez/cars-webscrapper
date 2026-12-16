"""Errors adapters raise, shared with the service."""


class ListingGone(ValueError):
    """The site says there is no car to offer: it is not offered any more (sold,
    reserved, unpublished, removed) or the vehicle is not a car (a motorcycle).
    Raise it only on that evidence: any other error means the car could not be
    read, and the search retries and reports it."""

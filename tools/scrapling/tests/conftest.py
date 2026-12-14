import pytest

from cars_extractors import pacing


@pytest.fixture(autouse=True)
def pacing_state(tmp_path, monkeypatch):
    """No test reads or writes the real record of requests."""
    directory = tmp_path / "pacing"
    monkeypatch.setattr(pacing, "STATE_DIR", directory)
    return directory

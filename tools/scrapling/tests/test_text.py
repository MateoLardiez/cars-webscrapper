import pytest

from cars_extractors.text import collapse_text, node_text, strip_text


@pytest.mark.parametrize(
    "value, expected",
    [("  Hola  ", "Hola"), ("A  B", "A  B"), ("  ", None), ("", None), (None, None), (5, None)],
)
def test_strip_text_keeps_inner_spaces(value, expected):
    assert strip_text(value) == expected


@pytest.mark.parametrize(
    "value, expected",
    [("  A \n  B  ", "A B"), ("Hola", "Hola"), ("  ", None), ("", None), (None, None), (5, None)],
)
def test_collapse_text_makes_one_space_between_words(value, expected):
    assert collapse_text(value) == expected


class _Node:
    def __init__(self, text: str) -> None:
        self._text = text

    def get_all_text(self) -> str:
        return self._text


def test_node_text_reads_the_first_node_with_single_spaces():
    assert node_text([_Node(" Hola \n mundo "), _Node("otro")]) == "Hola mundo"


@pytest.mark.parametrize("nodes", [[], None])
def test_node_text_is_empty_without_nodes(nodes):
    assert node_text(nodes) == ""

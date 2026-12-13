"""
Tests for the shopping list (issue #14): the pure parser/merger in
`app/exporters/shopping_list.py` and the endpoint POST /api/shopping-list.

The parser tests use ingredient lines as they appear on real German and English recipe
sites. No network and no LLM; the endpoint tests write recipes straight into the test
database.
"""

from collections.abc import Callable
from fractions import Fraction
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlmodel import Session

from app.exporters.shopping_list import (
    ShoppingLine,
    format_amount,
    ingredient_key,
    merge_ingredients,
    parse_ingredient,
    render_markdown,
)
from app.models import SavedItem, utc_now

Headers = dict[str, str]


def texts(recipes: list[tuple[str, list[str]]]) -> list[str]:
    """Merge recipes and return just the readable lines, to keep assertions short."""
    return [line.text for line in merge_ingredients(recipes)]


# --- parse_ingredient ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("line", "amount", "unit", "name"),
    [
        ("600 g Wirsingkohl", Fraction(600), "g", "Wirsingkohl"),
        ("600g Wirsingkohl", Fraction(600), "g", "Wirsingkohl"),
        ("1 Prise(n) Salz", Fraction(1), "Prise", "Salz"),
        ("2 Knoblauchzehen", Fraction(2), None, "Knoblauchzehen"),
        ("2 EL Olivenöl", Fraction(2), "EL", "Olivenöl"),
        ("1,5 kg Kartoffeln", Fraction(3, 2), "kg", "Kartoffeln"),
        ("1.5 kg potatoes", Fraction(3, 2), "kg", "potatoes"),
        ("1/2 TL Zimt", Fraction(1, 2), "TL", "Zimt"),
        ("1 1/2 cups flour", Fraction(3, 2), "cup", "flour"),
        ("½ Zitrone", Fraction(1, 2), None, "Zitrone"),
        ("1½ tsp salt", Fraction(3, 2), "tsp", "salt"),
        ("1 ½ cups flour", Fraction(3, 2), "cup", "flour"),
        ("0,250 kg Mehl", Fraction(1, 4), "kg", "Mehl"),
        ("2 von den Eiern", Fraction(2), None, "von den Eiern"),
        ("2 cups of flour", Fraction(2), "cup", "flour"),
        ("3 Stk. Eier", Fraction(3), "Stück", "Eier"),
        ("250 ml Milch, kalt", Fraction(250), "ml", "Milch, kalt"),
        ("  2   Zwiebeln,  fein gehackt ", Fraction(2), None, "Zwiebeln, fein gehackt"),
        ("1 Bund Petersilie", Fraction(1), "Bund", "Petersilie"),
        ("1 l Gemüsebrühe", Fraction(1), "l", "Gemüsebrühe"),
    ],
)
def test_parse_reads_amount_unit_and_name(
    line: str, amount: Fraction, unit: str | None, name: str
) -> None:
    """A clear leading quantity is split into amount, unit and name."""
    parsed = parse_ingredient(line)

    assert (parsed.amount, parsed.unit, parsed.name) == (amount, unit, name)


@pytest.mark.parametrize(
    "line",
    [
        "Salz",
        "Salz und Pfeffer nach Geschmack",
        "ca. 200 g Mehl",
        "Saft einer Zitrone",
        "2-3 EL Öl",
        "2 – 3 Zwiebeln",
        "2 bis 3 Zwiebeln",
        "2 to 3 onions",
        "1/0 Rätsel",
        "1.000 g Mehl",
        "1,500 kg Mehl",
        "500 g",
        "3",
    ],
)
def test_parse_keeps_everything_else_as_text(line: str) -> None:
    """No amount, a range or a bare quantity: no amount, no unit, the text unchanged."""
    parsed = parse_ingredient(line)

    assert (parsed.amount, parsed.unit, parsed.name) == (None, None, line)


def test_unknown_word_after_the_amount_is_part_of_the_name() -> None:
    """Only units from the explicit list are recognised, never guessed."""
    parsed = parse_ingredient("2 Zwiebeln")

    assert parsed.unit is None
    assert parsed.name == "Zwiebeln"


# --- format_amount ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (Fraction(2), "2"),
        (Fraction(3, 2), "1.5"),
        (Fraction(1, 3), "0.333"),
        (Fraction(5, 4), "1.25"),
        (Fraction(1, 100000), "0"),
    ],
)
def test_format_amount(value: Fraction, text: str) -> None:
    """Whole numbers have no decimals; others get at most three, without trailing zeros."""
    assert format_amount(value) == text


# --- merge_ingredients --------------------------------------------------------------


def test_same_ingredient_and_unit_is_summed_with_both_sources() -> None:
    """The core rule: add amounts, remember where each line came from."""
    lines = merge_ingredients([("Pasta", ["500 g Mehl"]), ("Brot", ["150 g Mehl", "1 Prise Salz"])])

    flour = next(line for line in lines if line.name == "Mehl")
    assert flour.text == "650 g Mehl"
    assert flour.sources == ["Pasta", "Brot"]


def test_names_match_ignoring_case_and_spaces() -> None:
    """ "Mehl" and "mehl" are the same ingredient; the first spelling is shown."""
    assert texts([("A", ["100 g Mehl"]), ("B", ["50 g  mehl"])]) == ["150 g Mehl"]


def test_grams_and_kilograms_are_combined() -> None:
    """g and kg are converted exactly; 1100 g is shown as 1.1 kg."""
    assert texts([("A", ["600 g Kartoffeln"]), ("B", ["0,5 kg Kartoffeln"])]) == [
        "1.1 kg Kartoffeln"
    ]


def test_millilitres_and_litres_are_combined() -> None:
    """ml and l are converted exactly; below 1000 ml the base unit stays."""
    assert texts([("A", ["250 ml Milch"]), ("B", ["0.25 l Milch"])]) == ["500 ml Milch"]
    assert texts([("A", ["750 ml Milch"]), ("B", ["1 l Milch"])]) == ["1.75 l Milch"]


def test_different_units_stay_separate() -> None:
    """EL and TL, or g and a cup, are never converted into each other."""
    assert texts([("A", ["1 EL Zucker", "1 TL Zucker", "100 g Zucker"])]) == [
        "1 EL Zucker",
        "100 g Zucker",
        "1 TL Zucker",
    ]


def test_amount_with_and_without_unit_stay_separate() -> None:
    """ "2 Zwiebeln" and "2 kg Zwiebeln" are different things."""
    assert texts([("A", ["2 Zwiebeln", "2 kg Zwiebeln"])]) == ["2 Zwiebeln", "2 kg Zwiebeln"]


def test_spaced_unicode_fraction_is_added_correctly() -> None:
    """ "1 ½" must not be read as 1 plus a name starting with "½" (that would give 2, not 3)."""
    assert texts([("A", ["1 ½ cups flour"]), ("B", ["1 1/2 cups flour"])]) == ["3 cup flour"]


def test_amounts_without_unit_and_a_single_large_amount() -> None:
    """Unit-less amounts are added; a single 1000 g is shown as 1 kg; sources are kept."""
    lines = merge_ingredients([("A", ["2 Eier", "1000 g Mehl"]), ("B", ["3 Eier", "Salz"])])

    assert [line.text for line in lines] == ["5 Eier", "1 kg Mehl", "Salz"]
    assert [line.sources for line in lines] == [["A", "B"], ["A"], ["B"]]


def test_fractions_add_exactly() -> None:
    """1/2 + 1/4 + ¼ is exactly 1; no floating point noise."""
    assert texts([("A", ["1/2 TL Zimt", "¼ TL Zimt"]), ("B", ["1/4 TL Zimt"])]) == ["1 TL Zimt"]


def test_unit_spellings_are_unified() -> None:
    """ "Esslöffel", "EL" and "el" are one unit; the display form is "EL"."""
    assert texts([("A", ["1 Esslöffel Honig"]), ("B", ["2 el Honig"])]) == ["3 EL Honig"]


def test_lines_without_amount_are_kept_and_identical_ones_merged() -> None:
    """Text lines are never dropped; the same words from two recipes become one line."""
    lines = merge_ingredients(
        [("A", ["Salz", "2-3 EL Öl"]), ("B", ["salz", "2-3 EL Öl", "Saft einer Zitrone"])]
    )

    assert [line.text for line in lines] == ["2-3 EL Öl", "Saft einer Zitrone", "Salz"]
    assert lines[2].sources == ["A", "B"]


def test_a_range_is_not_added_to_a_plain_amount() -> None:
    """ "2-3 Zwiebeln" stays its own line next to "1 Zwiebeln"."""
    assert texts([("A", ["2-3 Zwiebeln", "1 Zwiebeln"])]) == ["2-3 Zwiebeln", "1 Zwiebeln"]


def test_no_line_is_lost() -> None:
    """Every non-empty input line ends up in the output (summed or on its own)."""
    recipe = ["1 kg Mehl", "Salz", "ca. 5 g Hefe", "1/0 x", "2 Eier", "2 Eier"]

    result = merge_ingredients([("A", recipe)])

    assert len(result) == 5  # the two identical "2 Eier" are one line "4 Eier"
    assert "4 Eier" in [line.text for line in result]


def test_empty_input_gives_an_empty_list() -> None:
    """Nothing in, nothing out; blank lines are ignored."""
    assert merge_ingredients([]) == []
    assert merge_ingredients([("A", ["", "   "])]) == []


def test_order_is_alphabetical_and_independent_of_recipe_order() -> None:
    """
    The same recipes in another order give the same list (accents and case ignored in
    the order; the shown spelling is the first one seen, so compare in lower case).
    """
    first = [("A", ["1 Zwiebel", "200 g Butter"]), ("B", ["3 Äpfel", "1 EL butter"])]
    second = list(reversed(first))

    expected = ["3 äpfel", "1 el butter", "200 g butter", "1 zwiebel"]
    assert [t.lower() for t in texts(first)] == expected
    assert [t.lower() for t in texts(second)] == expected


def test_a_recipe_is_listed_once_per_line() -> None:
    """Two lines of the same recipe do not repeat its name in `sources`."""
    lines = merge_ingredients([("A", ["1 Ei", "2 Eier", "1 Ei"])])

    assert [line.sources for line in lines] == [["A"], ["A"]]


# --- grouping the same ingredient (#57) -----------------------------------------------

# Lines from a real test (2026-12-13), in the order the recipes gave them.
REAL_LINES = [
    ("Soup", ["1 tsp salt", "0.75 cup panko", "chopped parsley"]),
    ("Fish", ["1 Prise Salz", "150 g Panko", "1 Frühlingszwiebeln"]),
    ("Cake", ["1 TL Salz", "Etwas Puderzucker zum Bestäuben"]),
]


def test_real_test_lines_are_grouped_and_nothing_is_converted() -> None:
    """The salt lines and the panko lines sit together; no unit is converted or added."""
    result = merge_ingredients(REAL_LINES)
    result_texts = [line.text for line in result]

    # Group order is alphabetical by the group's first name.
    assert result_texts == [
        "chopped parsley",
        "Etwas Puderzucker zum Bestäuben",
        "1 Frühlingszwiebeln",
        "0.75 cup panko",
        "150 g Panko",
        "1 Prise Salz",
        "1 TL Salz",
        "1 tsp salt",
    ]
    salt = [line for line in result if "alz" in line.text or "salt" in line.text]
    assert len({line.group for line in salt}) == 1
    panko = [line for line in result if "anko" in line.text]
    assert len({line.group for line in panko}) == 1
    assert salt[0].group != panko[0].group


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("Salz", "SALZ"),
        ("Äpfel", "Apfel"),
        ("Zwiebeln", "Zwiebel"),
        ("Kartoffeln", "Kartoffel"),
        ("Tomaten", "Tomate"),
        ("Erbsen", "Erbse"),
        ("potatoes", "potato"),
        ("berries", "berry"),
        ("onions", "onion"),
        ("Panko", "panko,"),
        ("Mehl, Type 405", "Mehl"),
        ("Zwiebel (rot)", "Zwiebel"),
        ("  *Salz.", "Salz"),
        ("Nüsse", "Nuss"),
        ("Rote Zwiebeln", "rote zwiebel"),
    ],
)
def test_ingredient_key_ignores_case_accents_plurals_and_notes(first: str, second: str) -> None:
    """Spellings of one ingredient get the same key."""
    assert ingredient_key(first) == ingredient_key(second)


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("salt", "Salz"),
        ("pepper", "Pfeffer"),
        ("sugar", "Zucker"),
        ("flour", "Mehl"),
        ("egg", "Ei"),
        ("eggs", "Eier"),
        ("Ei", "Eier"),
        ("onions", "Zwiebel"),
        ("garlic", "Knoblauch"),
        ("milk", "Milch"),
        ("water", "Wasser"),
    ],
)
def test_synonyms_join_german_and_english(first: str, second: str) -> None:
    """The small synonym table joins the common German/English pairs."""
    assert ingredient_key(first) == ingredient_key(second)


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("Zwiebel", "Frühlingszwiebel"),
        ("Zwiebeln", "Frühlingszwiebeln"),
        ("Mehl", "Weizenmehl Type 405"),
        ("Mehl", "Weizenmehl"),
        ("Ei", "Eis"),
        ("Ei", "Eiweiß"),
        ("Reis", "Reismehl"),
        ("Reis", "Rei"),
        ("Mais", "Mai"),
        ("Salz", "Salzburger Nockerl"),
        ("Zucker", "Puderzucker"),
        ("Zucker", "brauner Zucker"),
        ("Butter", "Erdnussbutter"),
        ("Nuss", "Nudel"),
        ("Hefe", "Heft"),
        ("Tee", "Teer"),
        ("Pfeffer", "Paprika"),
        ("Olive", "Olivenöl"),
        ("2-3 Zwiebeln", "Zwiebeln"),
    ],
)
def test_ingredient_key_keeps_different_ingredients_apart(first: str, second: str) -> None:
    """Compound words, extra words and short look-alikes never end up in one group."""
    assert ingredient_key(first) != ingredient_key(second)


def test_short_words_are_not_cut_by_the_plural_rules() -> None:
    """Words under the stem limit stay as they are ("Reis" is not a plural)."""
    assert ingredient_key("Reis") == "reis"
    assert ingredient_key("Hefe") == "hefe"
    assert ingredient_key("Tee") == "tee"
    assert ingredient_key("Ei") == "ei"


def test_key_of_a_name_that_is_only_punctuation_does_not_crash() -> None:
    """A name with nothing left after cleaning falls back to the plain text."""
    assert ingredient_key("(optional)") == "(optional)"
    assert ingredient_key("") == ""


def test_inside_a_group_amount_lines_come_first_then_lines_without_amount() -> None:
    """Summed lines per unit first (by unit), the text lines of the same ingredient last."""
    lines = merge_ingredients(
        [("A", ["Salz", "1 TL Salz", "2 TL salt"]), ("B", ["1 Prise Salz", "3 TL Salz", "Pfeffer"])]
    )

    # The two "TL" lines have different names, so they are not added; they are adjacent.
    assert [line.text for line in lines] == [
        "Pfeffer",
        "1 Prise Salz",
        "2 TL salt",
        "4 TL Salz",
        "Salz",
    ]
    assert lines[1].group == lines[4].group != lines[0].group


def test_same_unit_across_spellings_is_still_only_added_for_equal_names() -> None:
    """Grouping only orders: "2 Eier" and "1 egg" are adjacent but not added to "3 Eier"."""
    lines = merge_ingredients([("A", ["2 Eier", "1 Ei", "1 egg"])])

    assert sorted(line.text for line in lines) == ["1 Ei", "1 egg", "2 Eier"]
    assert len({line.group for line in lines}) == 1


def test_group_order_does_not_depend_on_the_recipe_order() -> None:
    """Reversed recipes give the same lines, groups and labels."""
    first = merge_ingredients(REAL_LINES)
    second = merge_ingredients(list(reversed(REAL_LINES)))

    assert [(line.text, line.group) for line in first] == [
        (line.text, line.group) for line in second
    ]


def test_lines_of_different_groups_have_different_group_names() -> None:
    """The web groups consecutive lines by `group`, so two groups must never share a name."""
    lines = merge_ingredients(REAL_LINES)

    seen: list[str] = []
    for line in lines:
        if not seen or seen[-1] != line.group:
            assert line.group not in seen
            seen.append(line.group)


# --- render_markdown ----------------------------------------------------------------


def test_markdown_sets_off_groups_of_several_lines_with_blank_lines() -> None:
    """Every line stays a `- [ ]` task; a blank line sits around a multi-line group only."""
    markdown = render_markdown(merge_ingredients(REAL_LINES), ["Soup", "Fish", "Cake"])

    assert markdown == (
        "# Shopping list\n\n"
        "- [ ] chopped parsley\n"
        "- [ ] Etwas Puderzucker zum Bestäuben\n"
        "- [ ] 1 Frühlingszwiebeln\n"
        "\n"
        "- [ ] 0.75 cup panko\n"
        "- [ ] 150 g Panko\n"
        "\n"
        "- [ ] 1 Prise Salz\n"
        "- [ ] 1 TL Salz\n"
        "- [ ] 1 tsp salt\n"
        "\n## Recipes\n\n- Soup\n- Fish\n- Cake\n"
    )


def test_markdown_is_a_checklist_with_the_recipes_listed() -> None:
    """Each line is a `- [ ]` task; the recipe names follow in their own section."""
    lines = [ShoppingLine("650", "g", "Mehl", ["A"]), ShoppingLine(None, None, "Salz", ["A", "B"])]
    # A name with a line break (from a web page) is collapsed to one line.
    assert render_markdown(lines, ["A\nB"]).endswith("- A B\n")

    assert render_markdown(lines, ["A", "B"]) == (
        "# Shopping list\n\n- [ ] 650 g Mehl\n- [ ] Salz\n\n## Recipes\n\n- A\n- B\n"
    )


# --- POST /api/shopping-list --------------------------------------------------------


@pytest.fixture
def anna(register_and_login: Callable[[str], Headers]) -> Headers:
    """Return the auth header of a first test user."""
    return register_and_login("anna")


@pytest.fixture
def ben(register_and_login: Callable[[str], Headers]) -> Headers:
    """Return the auth header of a second test user."""
    return register_and_login("ben")


@pytest.fixture
def add_item(client: TestClient, engine: Engine) -> Callable[..., str]:
    """
    Return a helper that stores an item for a user and gives its ID.

    It writes the row directly (no extraction needed) so the tests control the recipe.
    The owner is found through `/api/auth/me`, which names the user behind a header.
    """

    def create(
        headers: Headers,
        name: str = "Soup",
        ingredients: list[str] | None = None,
        status: str | None = "ok",
        data: dict[str, Any] | None = None,
    ) -> str:
        """Insert one item; `data=None` builds a recipe from `name` and `ingredients`."""
        user_id = client.get("/api/auth/me", headers=headers).json()["id"]
        if data is None and status in ("ok", "done"):
            data = {"name": name, "ingredients": ingredients or [], "steps": []}
        now = utc_now()
        with Session(engine) as session:
            item = SavedItem(
                user_id=user_id,
                url=f"https://example.org/{name}-{now.timestamp()}-{id(data)}",
                title=name,
                category="recipes",
                category_label="Recipes",
                snapshot={},
                saved_at=now,
                updated_at=now,
                extraction_status=status,
                extraction_data=data,
            )
            session.add(item)
            session.commit()
            return item.id

    return create


def test_requires_login(client: TestClient) -> None:
    """Without a token the endpoint answers 401."""
    assert client.post("/api/shopping-list", json={"itemIds": ["x"]}).status_code == 401


def test_merges_two_recipes(
    client: TestClient, anna: Headers, add_item: Callable[..., str]
) -> None:
    """Amounts are summed and the response names the sources and recipes."""
    one = add_item(anna, "Pasta", ["500 g Mehl", "1 Prise(n) Salz"])
    two = add_item(anna, "Brot", ["150 g Mehl", "Wasser"], status="done")

    response = client.post("/api/shopping-list", json={"itemIds": [one, two]}, headers=anna)

    assert response.status_code == 200
    body = response.json()
    assert body["recipes"] == ["Pasta", "Brot"]
    assert body["skipped"] == []
    assert body["lines"][0] == {
        "amount": "650",
        "unit": "g",
        "name": "Mehl",
        "text": "650 g Mehl",
        "sources": ["Pasta", "Brot"],
        "group": "Mehl",
    }
    assert [line["text"] for line in body["lines"]] == ["650 g Mehl", "1 Prise Salz", "Wasser"]


def test_foreign_unknown_and_recipeless_items_are_skipped(
    client: TestClient, anna: Headers, ben: Headers, add_item: Callable[..., str]
) -> None:
    """Others' items and unknown IDs look the same; items without a recipe are named apart."""
    mine = add_item(anna, "Mine", ["1 Ei"])
    foreign = add_item(ben, "Secret", ["9 kg Gold"])
    failed = add_item(anna, "Failed", status="failed")
    pending = add_item(anna, "Pending", status="pending")

    response = client.post(
        "/api/shopping-list",
        json={"itemIds": [mine, foreign, "does-not-exist", failed, pending, mine]},
        headers=anna,
    )

    assert response.status_code == 200
    body = response.json()
    assert [line["text"] for line in body["lines"]] == ["1 Ei"]
    assert body["skipped"] == [
        {"itemId": foreign, "reason": "not_found"},
        {"itemId": "does-not-exist", "reason": "not_found"},
        {"itemId": failed, "reason": "no_recipe"},
        {"itemId": pending, "reason": "no_recipe"},
    ]
    assert "Gold" not in response.text


def test_an_outdated_stored_recipe_is_skipped(
    client: TestClient, anna: Headers, add_item: Callable[..., str]
) -> None:
    """A stored recipe that no longer fits the model does not break the whole list."""
    good = add_item(anna, "Good", ["1 Ei"])
    bad = add_item(anna, "Bad", data={"unexpected": True})

    response = client.post("/api/shopping-list", json={"itemIds": [good, bad]}, headers=anna)

    assert response.status_code == 200
    assert response.json()["skipped"] == [{"itemId": bad, "reason": "no_recipe"}]


def test_nothing_usable_gives_an_empty_json_list(
    client: TestClient, anna: Headers, add_item: Callable[..., str]
) -> None:
    """JSON answers 200 with no lines; the client shows the skipped reasons."""
    failed = add_item(anna, status="failed")

    response = client.post("/api/shopping-list", json={"itemIds": [failed]}, headers=anna)

    assert response.status_code == 200
    assert response.json()["lines"] == []


def test_markdown_download(client: TestClient, anna: Headers, add_item: Callable[..., str]) -> None:
    """`?format=markdown` returns a checklist as a file attachment."""
    one = add_item(anna, "Pasta", ["500 g Mehl"])
    two = add_item(anna, "Brot", ["150 g Mehl"])

    response = client.post(
        "/api/shopping-list?format=markdown", json={"itemIds": [one, two]}, headers=anna
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/markdown")
    assert 'filename="shopping-list.md"' in response.headers["content-disposition"]
    assert "- [ ] 650 g Mehl" in response.text
    assert "## Recipes" in response.text


def test_markdown_without_any_recipe_is_409(
    client: TestClient, anna: Headers, add_item: Callable[..., str]
) -> None:
    """There is nothing to download if no selected item has a recipe."""
    failed = add_item(anna, status="failed")

    response = client.post(
        "/api/shopping-list?format=markdown", json={"itemIds": [failed]}, headers=anna
    )

    assert response.status_code == 409


@pytest.mark.parametrize(
    "body",
    [{}, {"itemIds": []}, {"itemIds": [""]}, {"itemIds": ["x"] * 51}, {"itemIds": "abc"}],
)
def test_invalid_bodies_are_rejected(
    client: TestClient, anna: Headers, body: dict[str, Any]
) -> None:
    """A missing, empty or oversized list of IDs is a 422."""
    assert client.post("/api/shopping-list", json=body, headers=anna).status_code == 422


def test_unknown_format_is_rejected(client: TestClient, anna: Headers) -> None:
    """Only json and markdown exist."""
    response = client.post("/api/shopping-list?format=pdf", json={"itemIds": ["x"]}, headers=anna)

    assert response.status_code == 422

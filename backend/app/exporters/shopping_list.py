"""
Shopping list exporter: merge the ingredient lines of several recipes.

Ingredients are free text ("600 g Wirsingkohl", "1 Prise(n) Salz", "2 Knoblauchzehen"),
so a shopping list needs a small parser: it reads a leading amount and a unit, then adds
up lines with the same ingredient. The rules are deliberately conservative (ADR 0011):
when a line is not clearly understood it stays a separate line, because a shopping list
that silently loses or wrongly adds an item is worse than one that is a little long.

Lines of the same ingredient are also placed next to each other ("1 TL Salz", "1 Prise
Salz", "1 tsp salt"), see `ingredient_key`. Grouping only changes the order and never
converts or adds anything across units.

The module is pure: no database, no network, no randomness. The same input always gives
the same output.
"""

import re
import unicodedata
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from fractions import Fraction

# --------------------------------------------------------------------------- #
# Parsing a line
# --------------------------------------------------------------------------- #

# Single-character fractions that web pages use, and their value.
_UNICODE_FRACTIONS = {
    "½": Fraction(1, 2),
    "⅓": Fraction(1, 3),
    "⅔": Fraction(2, 3),
    "¼": Fraction(1, 4),
    "¾": Fraction(3, 4),
    "⅕": Fraction(1, 5),
    "⅖": Fraction(2, 5),
    "⅗": Fraction(3, 5),
    "⅘": Fraction(4, 5),
    "⅙": Fraction(1, 6),
    "⅚": Fraction(5, 6),
    "⅛": Fraction(1, 8),
    "⅜": Fraction(3, 8),
    "⅝": Fraction(5, 8),
    "⅞": Fraction(7, 8),
}

# One number. The alternatives are tried in this order, so the longest form wins:
#   "1 1/2"  mixed number (an integer, a space, a simple fraction)
#   "1/2"    simple fraction
#   "1½"     unicode fraction, optionally after an integer and a space ("1 ½", "½")
#   "1,5"    decimal with comma or dot ("600" is the same pattern without the decimals)
_NUMBER = (
    r"(?:\d+\s+\d+/\d+"
    r"|\d+/\d+"
    rf"|(?:\d+\s?)?[{''.join(_UNICODE_FRACTIONS)}]"
    r"|\d+(?:[.,]\d+)?)"
)

# A range such as "2-3", "2 – 3", "2 bis 3" or "2 to 3". Dashes: hyphen, en dash, em dash.
_RANGE_RE = re.compile(rf"^{_NUMBER}\s*(?:[-–—]|bis|to)\s*{_NUMBER}(?![\d/])", re.IGNORECASE)

# A leading amount. `(?![\d/])` stops the match in the middle of a longer number.
_AMOUNT_RE = re.compile(rf"^({_NUMBER})(?![\d/])")

# The first word after the amount, a unit candidate: letters, an optional "(n)" like in
# "Prise(n)", an optional dot ("Stk."). The lookahead insists the word ends there.
_WORD_RE = re.compile(r"^\s*([^\W\d_]+(?:\(n\))?)\.?(?=\s|$|[,;:)])", re.UNICODE)

# What a unit is, spelled the way recipes spell it (lower case) -> its display form.
# Explicit list on purpose: "Zwiebel" or "Dose" must not be guessed from the text; any
# word that is not here is simply part of the ingredient name.
_UNITS = {
    # weight
    "g": "g",
    "gr": "g",
    "gramm": "g",
    "kg": "kg",
    "kilo": "kg",
    "pfund": "Pfund",
    "oz": "oz",
    "lb": "lb",
    # volume
    "ml": "ml",
    "l": "l",
    "liter": "l",
    "litre": "l",
    "cl": "cl",
    "dl": "dl",
    # spoons and cups
    "el": "EL",
    "tl": "TL",
    "esslöffel": "EL",
    "teelöffel": "TL",
    "tbsp": "tbsp",
    "tablespoon": "tbsp",
    "tablespoons": "tbsp",
    "tsp": "tsp",
    "teaspoon": "tsp",
    "teaspoons": "tsp",
    "cup": "cup",
    "cups": "cup",
    "tasse": "Tasse",
    "tassen": "Tasse",
    "tasse(n)": "Tasse",
    # small amounts and countable packaging
    "prise": "Prise",
    "prisen": "Prise",
    "prise(n)": "Prise",
    "pinch": "pinch",
    "msp": "Msp",
    "stück": "Stück",
    "stücke": "Stück",
    "stk": "Stück",
    "bund": "Bund",
    "zehe": "Zehe",
    "zehen": "Zehe",
    "scheibe": "Scheibe",
    "scheiben": "Scheibe",
    "dose": "Dose",
    "dosen": "Dose",
    "dose(n)": "Dose",
    "packung": "Packung",
    "packungen": "Packung",
    "päckchen": "Päckchen",
    "pck": "Packung",
    "pkg": "Packung",
    "becher": "Becher",
    "can": "can",
    "cans": "can",
    "slice": "slice",
    "slices": "slice",
    "clove": "clove",
    "cloves": "clove",
}

# The only conversions we do: they are exact and the same in every language. A unit maps to
# (base unit, factor to the base unit). Everything else (EL <-> TL, cup <-> ml, ...) is
# not done: the factors differ by country or by ingredient, and a wrong sum is worse than
# two lines.
_BASE_UNITS = {
    "g": ("g", Fraction(1)),
    "kg": ("g", Fraction(1000)),
    "ml": ("ml", Fraction(1)),
    "l": ("ml", Fraction(1000)),
}

# A number with a thousands separator ("1.000", "1,500", "12.500"): in German "1.000 g" is
# one kilogram, in English "1,000" too, but "1.500" could also be 1.5. Too ambiguous to add
# up, so such lines stay text. A leading zero ("0,250") is a plain decimal.
_THOUSANDS_RE = re.compile(r"^[1-9]\d{0,2}[.,]\d{3}$")

# Words that may sit between a unit and the name without being part of it: "2 cups of flour".
_FILLER_RE = re.compile(r"^(?:of|von)\s+", re.IGNORECASE)


@dataclass(frozen=True)
class ParsedLine:
    """One ingredient line split into its parts. `amount` is None when there is none."""

    amount: Fraction | None
    unit: str | None
    name: str


def _to_fraction(text: str) -> Fraction | None:
    """
    Turn the text of one number into an exact fraction, or None if it is not valid.

    `Fraction` keeps 1/3 exact, so sums never pick up floating point errors.
    """
    text = text.strip()
    try:
        # "1 1/2": whole part plus fraction part.
        mixed = re.fullmatch(r"(\d+)\s+(\d+/\d+)", text)
        if mixed:
            return int(mixed.group(1)) + Fraction(mixed.group(2))
        # "1½" or "½": digits (optional) followed by a unicode fraction.
        if text[-1] in _UNICODE_FRACTIONS:
            whole_text = text[:-1].strip()
            whole = int(whole_text) if whole_text else 0
            return whole + _UNICODE_FRACTIONS[text[-1]]
        # "1/2", "1.5", "1,5", "600": Fraction reads all of these directly.
        return Fraction(text.replace(",", "."))
    except (ValueError, ZeroDivisionError):
        # "1/0" is not a quantity; the caller keeps the line as text.
        return None


def parse_ingredient(line: str) -> ParsedLine:
    """
    Split one ingredient line into amount, unit and name.

    Only a clear leading quantity is read. A line without one ("Salz", "ca. 200 g Mehl",
    "Saft einer Zitrone") or with a range ("2-3 EL Öl") comes back with `amount=None` and
    the whole text as the name, so it is never merged and never changed.

    Args:
        line: the raw ingredient text.

    Returns:
        The parsed parts. `unit` is the display form of a unit from the explicit list, or
        None if the word after the amount is not a known unit.
    """
    text = re.sub(r"\s+", " ", line).strip()
    if _RANGE_RE.match(text):
        return ParsedLine(None, None, text)
    match = _AMOUNT_RE.match(text)
    amount = _to_fraction(match.group(1)) if match else None
    if match is None or amount is None or _THOUSANDS_RE.match(match.group(1)):
        return ParsedLine(None, None, text)

    rest = text[match.end() :]
    unit: str | None = None
    word = _WORD_RE.match(rest)
    if word and word.group(1).lower() in _UNITS:
        unit = _UNITS[word.group(1).lower()]
        rest = rest[word.end() :]
        # Only after a unit: "2 cups of flour" -> "flour", but "2 von den Eiern" stays as is.
        rest = _FILLER_RE.sub("", rest.strip(" ,;:"))
    # "(n)" and the dot are consumed with the word; what is left is the name.
    name = rest.strip(" ,;:")
    if not name:
        # "2" or "500 g" alone: nothing to buy, keep the line as it was written.
        return ParsedLine(None, None, text)
    return ParsedLine(amount, unit, name)


# --------------------------------------------------------------------------- #
# Merging lines
# --------------------------------------------------------------------------- #


@dataclass
class ShoppingLine:
    """
    One line of the shopping list.

    `amount` is text ("650", "1.5") or None; `unit` is None for lines without one;
    `name` is the ingredient (for unparsed lines: the whole original text).
    `sources` are the names of the recipes the line came from, in the order the recipes
    were given.
    """

    amount: str | None
    unit: str | None
    name: str
    sources: list[str] = field(default_factory=list)
    # Shown name of the ingredient group the line belongs to (the same for every line of the
    # group; see `_group_lines`). Empty only for a line built by hand.
    group: str = ""

    @property
    def text(self) -> str:
        """The line as a person reads it: "650 g Mehl", "2 Zwiebeln" or "Salz"."""
        return " ".join(part for part in (self.amount, self.unit, self.name) if part)


def format_amount(value: Fraction) -> str:
    """
    Write an amount as text: "2" for whole numbers, otherwise up to three decimals.

    A dot is used as the decimal separator (languages differ; the dot is unambiguous).
    Trailing zeros are dropped ("1.50" -> "1.5").
    """
    if value.denominator == 1:
        return str(value.numerator)
    rounded = Decimal(value.numerator) / Decimal(value.denominator)
    text = f"{rounded:.3f}".rstrip("0").rstrip(".")
    # A tiny positive value that rounds to nothing still shows as "0"; amounts like that
    # do not occur in recipes.
    return text or "0"


def _with_unit_scale(total: Fraction, base: str) -> tuple[Fraction, str]:
    """Show 1100 g as 1.1 kg and 1500 ml as 1.5 l; smaller sums keep the base unit."""
    if total >= 1000:
        return total / 1000, "kg" if base == "g" else "l"
    return total, base


@dataclass
class _Group:
    """Lines that are added up: the same ingredient in the same unit family."""

    name: str  # spelling of the first line seen
    unit: str | None
    is_text: bool  # a line without a usable amount: never added up, `total` stays 0
    total: Fraction
    sources: list[str] = field(default_factory=list)


def _strip_accents(text: str) -> str:
    """
    Remove accents: "Äpfel" -> "Apfel", "Frühling" -> "Fruhling".

    NFKD splits "Ä" into "A" plus a combining mark; dropping the marks leaves the base letter.
    """
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(char for char in decomposed if not unicodedata.combining(char))


def _sort_key(line: ShoppingLine) -> tuple[str, str, str]:
    """
    Sort case-insensitively and without accents ("Äpfel" next to "Apfel", not after "Z").

    Unit and amount break ties, so the order is the same on every run.
    """
    return (_strip_accents(line.name.casefold()), (line.unit or "").casefold(), line.amount or "")


# --------------------------------------------------------------------------- #
# Grouping the same ingredient (ADR 0011, rule 10)
# --------------------------------------------------------------------------- #

# A small explicit synonym table, German <-> English, for the ingredients that appear in
# almost every recipe. Keys are the normalised, plural-folded forms (see `ingredient_key`);
# the value is the shared group key. Deliberately tiny: a word list that grows by guesses
# produces wrong groups, and a missed group only costs one line that is not adjacent.
_SYNONYMS = {
    "salt": "salz",
    "pepper": "pfeffer",
    "sugar": "zucker",
    "flour": "mehl",
    "egg": "ei",
    "eier": "ei",  # the German plural of "Ei" is irregular, so it is listed, not folded
    "onion": "zwiebel",
    "garlic": "knoblauch",
    "milk": "milch",
    "water": "wasser",
}

# Words that end in "s" without being a plural ("Reis", "Mais", "Couscous", "Kress").
_NOT_PLURAL_S = ("ss", "us", "is")
# English plural endings where "-es" is the plural: tomatoes, radishes, peaches, boxes.
_ES_ENDINGS = ("oes", "ches", "shes", "xes", "zes", "sses")


def _fold_plural(word: str) -> str:
    """
    Reduce a plural to its singular with a few safe rules, so both forms get one key.

    Only the key is changed, never the text the user sees. Each rule keeps a stem of at least
    four letters (three for "-s"), so short words ("Ei", "Reis", "Hefe", "Tee") are never cut.
    The result need not be a correct word ("Tomaten" and "Tomate" both become "tomat"); it only
    has to be the same for the singular and the plural of one ingredient.

    - English: "-ies" -> "y" (berries), "-oes/-ches/-shes/-xes/-zes" without "es" (tomatoes),
      other "-s" without "s" (onions, peas), except "-ss/-us/-is".
    - German: "-ln"/"-rn" without "n" (Zwiebeln, Mandeln), "-en" without "en" (Tomaten,
      Erbsen), a final "-e" is dropped (Tomate, Erbse), so singular and plural meet.
    - Umlauts are already gone when this runs ("Äpfel" is "apfel").
    """
    if not word.replace("-", "").isalpha():
        return word  # "405", "2%": not a word
    if word.endswith("ies") and len(word) - 3 >= 3:
        word = word[:-3] + "y"
    elif word.endswith(_ES_ENDINGS) and len(word) - 2 >= 4:
        word = word[:-2]
    elif word.endswith("s") and not word.endswith(_NOT_PLURAL_S) and len(word) - 1 >= 3:
        word = word[:-1]
    if word.endswith(("ln", "rn")) and len(word) - 1 >= 4:
        return word[:-1]
    if word.endswith("en") and len(word) - 2 >= 4:
        return word[:-2]
    if word.endswith("e") and len(word) - 1 >= 4:
        return word[:-1]
    return word


def ingredient_key(name: str) -> str:
    """
    Return the key under which lines of the same ingredient are grouped.

    The key is built from the name only, in these steps (ADR 0011):
    1. lower case and without accents ("Äpfel" -> "apfel", "ß" -> "ss");
    2. notes in brackets and everything after the first comma are ignored
       ("Mehl, Type 405" -> "mehl", "Zwiebel (rot)" -> "zwiebel");
    3. surrounding punctuation and extra spaces are removed;
    4. the last word is folded to its singular (`_fold_plural`);
    5. the explicit synonym table maps the result ("salt" -> "salz").

    Nothing else is guessed. Compound words are not split, so "Zwiebel" and
    "Frühlingszwiebel" stay apart; several words stay several words, so "Mehl" and
    "Weizenmehl Type 405" stay apart.

    Args:
        name: the ingredient name of a line (without amount and unit).

    Returns:
        The group key; the cleaned-up lower-case name if nothing is left after cleaning.
    """
    plain = _strip_accents(name.casefold())
    # `\([^)]*\)` is a bracket note; `split(",")[0]` keeps the text before the first comma.
    head = re.sub(r"\([^)]*\)", " ", plain).split(",")[0]
    # Other punctuation becomes a space; hyphens stay ("bio-zitrone").
    words = [word.strip("-_") for word in re.sub(r"[^\w\s-]", " ", head).split()]
    words = [word for word in words if word]
    if not words:
        return " ".join(plain.split())
    words[-1] = _fold_plural(words[-1])
    key = " ".join(words)
    return _SYNONYMS.get(key, key)


def _group_lines(lines: list[ShoppingLine]) -> list[ShoppingLine]:
    """
    Put lines of the same ingredient next to each other and label them with a group name.

    The group is shown under the name of its alphabetically first member ("salt" for "salt"
    and "Salz"); this does not depend on the order of the recipes. Groups are ordered by that
    name. Inside a group the lines that have an amount come first (by unit), then the lines
    without one. Lines are only reordered, never changed or merged.
    """
    members: dict[str, list[ShoppingLine]] = {}
    for line in lines:
        members.setdefault(ingredient_key(line.name), []).append(line)

    def group_order(item: tuple[str, list[ShoppingLine]]) -> tuple[tuple[str, str, str], str]:
        """Order groups by the sort key of their first member; the group key breaks ties."""
        return (min(_sort_key(line) for line in item[1]), item[0])

    def line_order(line: ShoppingLine) -> tuple[bool, str, str, str]:
        """Inside a group: lines with an amount (False) first, then unit, name, amount."""
        name, unit, amount = _sort_key(line)
        return (line.amount is None, unit, name, amount)

    ordered: list[ShoppingLine] = []
    for _, group in sorted(members.items(), key=group_order):
        group.sort(key=line_order)
        label = min(group, key=_sort_key).name
        for line in group:
            line.group = label
        ordered.extend(group)
    return ordered


def merge_ingredients(recipes: Sequence[tuple[str, Sequence[str]]]) -> list[ShoppingLine]:
    """
    Merge the ingredient lines of several recipes into one shopping list.

    Merge rules (ADR 0011):
    - Two lines are added up only if both have an amount, the ingredient name is equal
      (ignoring case and extra spaces) and the unit is equal after the exact conversions
      g/kg and ml/l.
    - A line without an amount, with a range, or with anything else the parser does not
      understand is kept as its own line. Identical text lines (same words, ignoring
      case) are listed once with both sources ("Salz" from two recipes).
    - No line is ever dropped, except an empty one.
    - Lines of the same ingredient (`ingredient_key`) are placed together as one group, in
      alphabetical order of the groups. Inside a group the lines with an amount come first
      (by unit), then the lines without one. Nothing is converted or added across units. The
      result does not depend on the order of the recipes.

    Args:
        recipes: pairs of (recipe name, its ingredient lines), in the order the user picked.

    Returns:
        The merged lines. `sources` of a line lists each recipe name once.
    """
    groups: dict[tuple[str, str | None, str], _Group] = {}
    for recipe_name, ingredients in recipes:
        for raw in ingredients:
            parsed = parse_ingredient(raw)
            if not parsed.name:
                continue  # an empty line has nothing to buy
            name_key = parsed.name.casefold()
            if parsed.amount is None:
                # Text line: the key is the whole text, so only identical text merges.
                key = ("text", None, name_key)
                group = groups.setdefault(key, _Group(parsed.name, None, True, Fraction(0)))
            else:
                base, factor = _BASE_UNITS.get(parsed.unit or "", (parsed.unit, Fraction(1)))
                key = ("amount", base, name_key)
                group = groups.setdefault(key, _Group(parsed.name, base, False, Fraction(0)))
                group.total += parsed.amount * factor
            if recipe_name not in group.sources:
                group.sources.append(recipe_name)

    lines: list[ShoppingLine] = []
    for group in groups.values():
        if group.is_text:
            lines.append(ShoppingLine(None, None, group.name, group.sources))
            continue
        total, unit = group.total, group.unit
        if unit in ("g", "ml"):
            total, unit = _with_unit_scale(total, unit)
        lines.append(ShoppingLine(format_amount(total), unit, group.name, group.sources))
    return _group_lines(lines)


# --------------------------------------------------------------------------- #
# Output
# --------------------------------------------------------------------------- #


def render_markdown(lines: Sequence[ShoppingLine], recipe_names: Sequence[str]) -> str:
    """
    Render the list as a Markdown checklist, one `- [ ] 650 g Mehl` per line.

    Task list syntax is understood by many note apps; as plain text it is still readable.
    The recipes the list was made from follow at the end, so the checklist itself stays
    clean. Ingredient text comes from web pages but is shown only as plain text, so
    nothing here can run.
    """
    parts = ["# Shopping list", ""]
    # Group sizes: a group with several lines is set off by a blank line before and after,
    # so "1 TL Salz / 1 Prise Salz / 1 tsp salt" reads as one block. Single lines stay
    # tight. A blank line inside a Markdown list is still a valid checklist.
    sizes = Counter(line.group for line in lines)
    previous_group: str | None = None
    for line in lines:
        starts_group = previous_group is not None and line.group != previous_group
        if starts_group and (sizes[line.group] > 1 or sizes[str(previous_group)] > 1):
            parts.append("")
        parts.append(f"- [ ] {line.text}")
        previous_group = line.group
    if recipe_names:
        parts.extend(["", "## Recipes", ""])
        # Recipe names come from web pages: collapse line breaks so they cannot break the list.
    parts.extend(f"- {' '.join(name.split())}" for name in recipe_names)
    return "\n".join(parts) + "\n"

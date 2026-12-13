# ADR 0011 — Shopping list: how ingredient lines are merged

- **Status:** accepted
- **Date:** 2026-12-13
- **Deciders:** Project Pocket team (2 people)

## Context

Issue #14: select several recipes and get one shopping list. Ingredients are free-text lines
("600 g Wirsingkohl", "1 Prise(n) Salz", "2 Knoblauchzehen", "½ TL Zimt") in German and English;
the internal `Recipe` model has no structured amounts. A list that silently adds the wrong things or
loses a line is worse than a long one, so the rule of thumb is: **when unsure, do not merge, and
never drop a line.**

## Decision

1. **Pure module, no new dependency.** `backend/app/exporters/shopping_list.py` (no database, no
   network). An ingredient-parser library was not added: the formats we meet are few and a library
   would still need our unit rules.
2. **Parsing.** Only a clear _leading_ amount is read: integers, decimals with comma or dot
   (`1,5`, `1.5`), simple fractions (`1/2`), mixed numbers (`1 1/2`) and unicode fractions (`½`,
   `1½`). Exact `Fraction` arithmetic, so `1/3 + 1/3 + 1/3` is exactly 1. A unit is the next word
   _if_ it is in an explicit list (g, kg, ml, l, EL, TL, tbsp, tsp, cup, Tasse, Prise(n), Msp,
   Stück/Stk, Bund, Zehe, Dose, Packung, ..., in German and English, case-insensitive; display form
   unified: "Esslöffel" and "el" become "EL"). Any other word belongs to the name ("2 Zwiebeln" has
   no unit). A leading "of"/"von" after the unit is dropped ("2 cups of flour").
3. **Not parsed, kept as text:** no amount ("Salz", "Saft einer Zitrone"), an amount with a prefix
   ("ca. 200 g Mehl"), ranges ("2-3 EL Öl", "2 bis 3", "2 to 3"; a range cannot be added to a number
   without inventing a value), a bare quantity without a name, an invalid fraction (`1/0`). These
   lines keep their original text. So does an amount with a thousands separator ("1.000 g",
   "1,500 kg"): German "1.000" is a thousand, but "1.500" could be one and a half, so it is too
   ambiguous to add. Two text lines with the same words (ignoring case and spaces)
   are listed once with both sources.
4. **Merging.** Lines are added only if both have an amount, the **name is equal** (ignoring case
   and spaces; the first spelling is shown) and the **unit is equal**. The name is compared in full:
   "Zwiebel" and "Zwiebel, fein gehackt" stay two lines (no stemming, no plural folding, no word
   lists: they would be wrong often enough to matter). _Adding_ stays this strict; the looser
   matching of rule 10 only decides which lines sit next to each other.
5. **Unit conversion: only g <-> kg and ml <-> l.** They are exact and identical everywhere. A sum of
   1000 or more is shown in kg / l ("600 g + 0.5 kg" gives "1.1 kg"). Everything else (EL <-> TL,
   cup <-> ml, "1 Zwiebel" <-> "150 g Zwiebel") depends on country or ingredient and stays separate:
   "1 EL Zucker" and "100 g Zucker" are two lines.
6. **Order: alphabetical** by name (case- and accent-insensitive: "Äpfel" next to "Apfel"), then
   unit. Reason: deterministic, independent of the order in which recipes were ticked, and the same
   ingredient from different recipes ends up adjacent when the unit differs. Grouping by recipe
   would defeat merging; grouping by supermarket aisle needs data we do not have. Text lines sort
   by their text, so a line starting with a digit ("2-3 EL Öl") comes first.
7. **Sources.** Every line keeps the names of the recipes it came from (shown in the web list,
   listed once at the end of the Markdown file).
8. **API.** `POST /api/shopping-list` with `{ "itemIds": [...] }` (1 to 50). Only the user's own
   items are read. An unknown or foreign ID is **skipped, not a 404**, and reported as `not_found`
   (the same answer for both, so nobody can probe IDs); an item without a recipe is skipped as
   `no_recipe`. Reason: one deleted or still-extracting recipe must not spoil a list of five.
   `?format=markdown` returns an attachment `shopping-list.md` with `- [ ] 650 g Mehl` lines (409
   if no item had a recipe). A POST, not a GET, because the body carries up to 50 IDs. Nothing is
   stored.
9. **Web.** A checkbox on cards with a recipe, a "Shopping list (n)" button, a panel above the cards
   with the lines, "Download as Markdown" and "Copy" (the clipboard gets the same Markdown text).
   The selection survives paging but not leaving the list.

10. **Grouping (issue #57).** Feedback from the first real test: "1 tsp salt", "1 Prise Salz" and
    "1 TL Salz" ended up apart. Every line now gets a **group key** from its name (`ingredient_key`):
    lower case and without accents ("Äpfel" = "Apfel"); brackets and everything after the first
    comma ignored ("Mehl, Type 405" = "Mehl", "Zwiebel (rot)" = "Zwiebel"); surrounding punctuation
    removed; the **last word folded to its singular** with a few rules, each keeping a stem of
    at least four letters (three for "-s"): English "-ies" to "-y", "-oes/-ches/-shes/-xes/-zes"
    without "es", other "-s" without "s" (not "-ss/-us/-is": "Reis", "Mais" stay), German "-ln/-rn"
    without "n" (Zwiebeln), "-en" without "en" and a final "-e" dropped (Tomaten = Tomate); then a
    **tiny synonym table** of ten pairs: salt/Salz, pepper/Pfeffer, sugar/Zucker, flour/Mehl,
    egg/Ei/Eier, onion/Zwiebel, garlic/Knoblauch, milk/Milch, water/Wasser. Reason for the table:
    these appear in almost every recipe in both languages and cannot be derived by rules; a longer
    list would start guessing. Lines with the same key form a **group**: groups are ordered by the
    alphabetically first name in the group, inside a group the lines with an amount come first
    (ordered by unit, then name), then lines without one. **Grouping only reorders.** Amounts are
    still added by rule 4 and 5 only, so "2 Eier" and "1 Ei" are adjacent but stay two lines, and
    a wrong group costs only adjacency, never a wrong amount.
    **What stays apart on purpose:** compound words ("Zwiebel" and "Frühlingszwiebel", "Zucker" and
    "Puderzucker"), anything with more words ("Mehl" and "Weizenmehl Type 405", "Zucker" and "brauner
    Zucker", "chopped parsley" and "Petersilie"). **What joins on purpose although it differs:** a
    comma note is ignored, so "Mehl, Type 405" and "Mehl, Type 550" sit in the group "Mehl" (still
    separate lines); a bare "pepper"/"peppers" is read as black pepper.
    API: each line carries `group` (display name of its group, the same for all its lines;
    additive, old clients ignore it); consecutive lines with the same `group` belong together.
    Markdown: still one `- [ ]` per line, with a blank line before and after a group of several
    lines (a plain label would break the checklist). Web: such a group gets a bar on the left.

## Consequences

- Known limits: plural folding and synonyms only for grouping, not for adding (rule 10); no
  adjective removal ("chopped parsley" is not grouped with "Petersilie"); the plural rules are
  heuristics (irregular plurals such as "Eier" need a table entry; a missed group only costs
  adjacency); no unit conversion beyond g/kg and ml/l, amounts printed with a dot and at most three decimals
  (`1/3` becomes `0.333`), lines of other languages work only as far as the unit list covers them.
  The user sees every source, so a wrong merge is easy to spot; a missed merge only costs a line.
- Adding a unit is one entry in `_UNITS`; adding a conversion needs a new rule here first.
- A CSV export of the list can be added later from the same `ShoppingLine` objects.

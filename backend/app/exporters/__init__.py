"""
Exporters package.

Exports are always *derived* formats: the internal format stays JSON (recipes
modelled after schema.org/Recipe). Implemented exporters:

- `mealie.py` — one recipe as schema.org/Recipe JSON, which Mealie imports;
- `mealie_client.py` — the manual push of that JSON to a configured Mealie;
- `recipe_csv.py` — one row per extracted recipe for a spreadsheet.

CSV for the whole item list, shopping lists and PDF are still planned. See
docs/PROGRESS.md (M5).
"""

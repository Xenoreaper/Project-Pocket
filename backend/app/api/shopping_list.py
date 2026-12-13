"""
Shopping list endpoint: POST /api/shopping-list.

The user picks several saved recipes; the server merges their ingredient lines
(`app/exporters/shopping_list.py`) and answers with JSON or a Markdown file. Nothing is
stored: the list is computed from the recipes on every request.
"""

from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import Field, ValidationError
from sqlmodel import select

from app.api.schemas import ApiModel
from app.auth import CurrentUser, SessionDep
from app.exporters.shopping_list import merge_ingredients, render_markdown
from app.extraction.base import STATUS_DONE, STATUS_OK
from app.extraction.recipe import Recipe
from app.models import SavedItem

router = APIRouter(prefix="/shopping-list", tags=["shopping-list"])

# More than this is not a shopping trip; the limit also bounds the work of one request.
MAX_ITEMS = 50


class ShoppingListRequest(ApiModel):
    """Body of POST /api/shopping-list: the IDs of the saved pages to shop for."""

    item_ids: list[Annotated[str, Field(min_length=1, max_length=100)]] = Field(
        min_length=1, max_length=MAX_ITEMS
    )


class ShoppingLineResponse(ApiModel):
    """One merged line. `text` is the same line ready to read ("650 g Mehl")."""

    amount: str | None
    unit: str | None
    name: str
    text: str
    # Names of the recipes the line came from.
    sources: list[str]
    # Same ingredient group (#57): consecutive lines with the same `group` belong together
    # ("1 TL Salz", "1 Prise Salz", "1 tsp salt"). The value is the group's display name.
    # Added later; clients that ignore it still work.
    group: str


class SkippedItem(ApiModel):
    """An ID that contributed no recipe, and why."""

    item_id: str
    # "no_recipe": the item has no extracted recipe (yet). "not_found": no such item
    # among the user's own; foreign and non-existing IDs are indistinguishable on purpose.
    reason: Literal["no_recipe", "not_found"]


class ShoppingListResponse(ApiModel):
    """The merged list, the recipes it was made from and the IDs that were skipped."""

    lines: list[ShoppingLineResponse]
    # Recipe names in the order of the request.
    recipes: list[str]
    skipped: list[SkippedItem]


@router.post(
    "",
    response_model=ShoppingListResponse,
    summary="Merge the ingredients of several recipes into a shopping list",
    responses={
        200: {"content": {"text/markdown": {}}, "description": "JSON, or Markdown if asked for"}
    },
)
def create_shopping_list(
    payload: ShoppingListRequest,
    user: CurrentUser,
    session: SessionDep,
    # `format=markdown` returns a downloadable checklist instead of JSON.
    output: Annotated[Literal["json", "markdown"], Query(alias="format")] = "json",
) -> ShoppingListResponse | Response:
    """
    Build one shopping list from the user's recipes.

    Only the user's own items are used. An ID that is unknown, belongs to someone else, or
    has no extracted recipe is skipped and reported in `skipped` (the request still
    succeeds): the web app lets the user select several recipes, and one that was deleted
    or is still being extracted should not spoil the rest. Unknown and foreign IDs get
    the same `not_found` answer, so nobody can probe for other users' IDs.

    Raises:
        HTTPException: 409 if `format=markdown` is asked for but no selected item has a
            recipe (there is nothing to download).
    """
    # Drop repeated IDs but keep the order of the request.
    ids = list(dict.fromkeys(payload.item_ids))
    rows = session.exec(
        # `in_` is SQL `IN (...)`; the `user_id` filter is what keeps foreign items out.
        select(SavedItem).where(SavedItem.user_id == user.id, SavedItem.id.in_(ids))  # type: ignore[attr-defined]
    ).all()
    by_id = {row.id: row for row in rows}

    recipes: list[tuple[str, list[str]]] = []
    skipped: list[SkippedItem] = []
    for item_id in ids:
        item = by_id.get(item_id)
        if item is None:
            skipped.append(SkippedItem(item_id=item_id, reason="not_found"))
            continue
        recipe = _stored_recipe(item)
        if recipe is None:
            skipped.append(SkippedItem(item_id=item_id, reason="no_recipe"))
            continue
        recipes.append((recipe.name, recipe.ingredients))

    lines = merge_ingredients(recipes)
    # The same recipe name twice (two saved pages of one recipe) is shown once.
    names = list(dict.fromkeys(name for name, _ in recipes))

    if output == "markdown":
        if not recipes:
            raise HTTPException(409, "None of the selected pages has a recipe.")
        return Response(
            content=render_markdown(lines, names).encode("utf-8"),
            media_type="text/markdown",
            headers={"Content-Disposition": 'attachment; filename="shopping-list.md"'},
        )
    return ShoppingListResponse(
        lines=[
            ShoppingLineResponse(
                amount=line.amount,
                unit=line.unit,
                name=line.name,
                text=line.text,
                sources=line.sources,
                group=line.group,
            )
            for line in lines
        ],
        recipes=names,
        skipped=skipped,
    )


def _stored_recipe(item: SavedItem) -> Recipe | None:
    """
    Return the item's recipe, or None if it has none that can be used.

    "ok" = extracted by script or LLM, "done" = confirmed or edited by the user. A stored
    row that no longer fits the `Recipe` model counts as "no recipe" here (the export
    endpoints answer 409 for it instead; a list should survive one bad row).
    """
    if item.extraction_status not in (STATUS_OK, STATUS_DONE) or not item.extraction_data:
        return None
    try:
        return Recipe.model_validate(item.extraction_data)
    except ValidationError:
        return None

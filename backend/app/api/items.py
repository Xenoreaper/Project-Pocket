"""
Synced page endpoints under /api/items.

The extension uploads one page per request. That keeps retries simple: if a sync
stops halfway, the pages already uploaded stay done. Every query filters by the
logged-in user, which is what keeps pockets private.
"""

import re
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import AwareDatetime, Field, ValidationError
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.api.schemas import ApiModel
from app.auth import CurrentUser, SessionDep
from app.config import Settings, get_settings
from app.exporters.mealie import mealie_recipe_json, to_mealie_recipe
from app.exporters.mealie_client import MealieError, MealieNotConfiguredError, push_recipe
from app.exporters.recipe_csv import render_recipe_csv
from app.extraction import run_extraction
from app.extraction.base import STATUS_OK
from app.extraction.recipe import Recipe
from app.models import SavedItem, as_utc, to_stored_utc, utc_now

router = APIRouter(prefix="/items", tags=["items"])

# `Depends(get_settings)` lets tests replace the settings for one test (the
# `use_settings` fixture) and keeps the Mealie token out of the route code.
SettingsDep = Annotated[Settings, Depends(get_settings)]

# The extension limits one page to 200,000 bytes. The margin leaves room for the
# fields only the API has, such as the category label.
MAX_ITEM_BYTES = 256_000

# The same rule as `isCategoryId` in packages/shared.
_CATEGORY_PATTERN = r"^(recipes|diy|lyrics|other|custom:[A-Za-z0-9_-]+)$"
_MAX_URL_CHARS = 8_192


class SnapshotPayload(ApiModel):
    """Mirrors `PageSnapshot` in packages/shared."""

    # Arbitrary third-party JSON. It is stored as sent; the extraction plugins
    # (app/extraction) must cope with any shape.
    json_ld: list[Any]
    text: str
    captured_at: str
    truncated: bool


class ItemPayload(ApiModel):
    """Body of POST /api/items. The limits match `lib/storage.ts` in the extension."""

    url: str = Field(min_length=1, max_length=_MAX_URL_CHARS)
    title: str = Field(min_length=1, max_length=500)
    favicon: str | None = Field(default=None, max_length=_MAX_URL_CHARS)
    description: str | None = Field(default=None, max_length=500)
    site_name: str | None = Field(default=None, max_length=200)
    canonical_url: str | None = Field(default=None, max_length=_MAX_URL_CHARS)
    lang: str | None = Field(default=None, max_length=35)
    category: str = Field(pattern=_CATEGORY_PATTERN)
    # 100 rather than 40: if a definition is missing, the label falls back to the
    # longer `custom:<uuid>` ID.
    category_label: str = Field(min_length=1, max_length=100)
    tags: list[Annotated[str, Field(max_length=40)]] = Field(default_factory=list, max_length=20)
    note: str = Field(default="", max_length=5_000)
    snapshot: SnapshotPayload
    # `AwareDatetime` rejects timestamps without a time zone, which would be
    # ambiguous when comparing versions.
    saved_at: AwareDatetime
    updated_at: AwareDatetime


class ItemResponse(ApiModel):
    """An item as clients see it. The large snapshot is left out."""

    id: str
    url: str
    title: str
    favicon: str | None
    description: str | None
    site_name: str | None
    canonical_url: str | None
    lang: str | None
    category: str
    category_label: str
    tags: list[str]
    note: str
    saved_at: AwareDatetime
    updated_at: AwareDatetime
    synced_at: AwareDatetime
    # "ok", "failed" or "not_applicable"; null for items saved before extraction
    # existed. The recipe itself is large, so it has its own endpoint below.
    extraction_status: str | None


class RecipeResponse(ApiModel):
    """
    The extraction result of one item (GET /api/items/{id}/recipe).

    A separate endpoint, not a field of `ItemResponse`: recipes are big, and list
    pages should stay small. The web app asks for a recipe only when it shows one.
    """

    status: str | None
    # Set only if `status` is "ok".
    recipe: Recipe | None
    # Set only if `status` is "failed".
    error: str | None


class ItemListResponse(ApiModel):
    """One page of items, plus the total for paging controls."""

    items: list[ItemResponse]
    total: int


class MealiePushResponse(ApiModel):
    """Result of POST /api/items/{id}/export/mealie: the recipe Mealie created."""

    # Mealie's URL slug of the new recipe, e.g. "tomato-soup". The web app shows
    # it to the user; it is not a Pocket ID.
    slug: str


def _to_response(item: SavedItem) -> ItemResponse:
    """Convert a database row to its API shape, restoring UTC on timestamps."""
    return ItemResponse(
        id=item.id,
        url=item.url,
        title=item.title,
        favicon=item.favicon,
        description=item.description,
        site_name=item.site_name,
        canonical_url=item.canonical_url,
        lang=item.lang,
        category=item.category,
        category_label=item.category_label,
        tags=item.tags,
        note=item.note,
        saved_at=as_utc(item.saved_at),
        updated_at=as_utc(item.updated_at),
        synced_at=as_utc(item.synced_at),
        extraction_status=item.extraction_status,
    )


def _find_item(session: Session, user_id: str, url: str) -> SavedItem | None:
    """Find a user's item by URL. Items of other users are never returned."""
    return session.exec(
        select(SavedItem).where(SavedItem.user_id == user_id, SavedItem.url == url)
    ).first()


def _own_item(session: Session, user_id: str, item_id: str) -> SavedItem:
    """
    Return one of the user's items by ID.

    Raises:
        HTTPException: 404 if the item does not exist or belongs to someone
            else. The same answer for both, so nobody can probe for other
            users' IDs.
    """
    item = session.exec(
        select(SavedItem).where(SavedItem.id == item_id, SavedItem.user_id == user_id)
    ).first()
    if item is None:
        raise HTTPException(404, "Item not found.")
    return item


def _recipe_for_export(item: SavedItem) -> Recipe:
    """
    Return the stored recipe of an item, or refuse the export with a clear error.

    Raises:
        HTTPException: 409 if the item has no extracted recipe, or if the stored
            JSON no longer fits the current `Recipe` model.
    """
    if item.extraction_status != STATUS_OK or not item.extraction_data:
        raise HTTPException(409, "This item has no extracted recipe to export.")
    try:
        # The stored JSON is camelCase, so `model_validate` reads it through the
        # aliases. Re-validating also protects against an old row after a model
        # change.
        return Recipe.model_validate(item.extraction_data)
    except ValidationError as error:
        raise HTTPException(409, "The stored recipe is outdated; save the page again.") from error


def _file_stem(name: str) -> str:
    """
    Turn a recipe name into a short ASCII file name for the download header.

    Non-ASCII letters are dropped, because a raw umlaut in a `Content-Disposition`
    header is not portable; an empty result falls back to "recipe".
    """
    stem = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return stem[:80] or "recipe"


def _attachment(body: bytes, media_type: str, filename: str) -> Response:
    """Return a response that the browser offers as a file download."""
    return Response(
        content=body,
        media_type=media_type,
        # The stem is ASCII by construction; the quoting keeps the filename a
        # single header value.
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def _copy_payload(item: SavedItem, payload: ItemPayload) -> None:
    """Copy the fields the client owns onto a database row."""
    item.title = payload.title
    item.favicon = payload.favicon
    item.description = payload.description
    item.site_name = payload.site_name
    item.canonical_url = payload.canonical_url
    item.lang = payload.lang
    item.category = payload.category
    item.category_label = payload.category_label
    item.tags = payload.tags
    item.note = payload.note
    # `by_alias` keeps the stored JSON in the same camelCase as `PageSnapshot`.
    item.snapshot = payload.snapshot.model_dump(by_alias=True)
    item.updated_at = to_stored_utc(payload.updated_at)
    item.synced_at = utc_now()
    # Run extraction on every accepted version, so the result always matches the
    # stored snapshot. It is synchronous (a few dict lookups) and never raises.
    outcome = run_extraction(item.category, item.snapshot)
    item.extraction_status = outcome.status
    # `by_alias` gives camelCase, the same JSON the API returns.
    item.extraction_data = outcome.data.model_dump(by_alias=True) if outcome.data else None
    item.extraction_error = outcome.error


def _update_if_newer(session: Session, item: SavedItem, payload: ItemPayload) -> None:
    """
    Apply an upload unless the server already has the same or a newer version.

    With two browsers, the most recent edit wins. An equal timestamp is a repeated
    upload after a lost response, which changes nothing.
    """
    if to_stored_utc(payload.updated_at) <= item.updated_at:
        return
    _copy_payload(item, payload)
    # Another browser may have saved this page earlier, so keep the first date.
    item.saved_at = min(item.saved_at, to_stored_utc(payload.saved_at))
    session.add(item)
    session.commit()
    session.refresh(item)


@router.post("", response_model=ItemResponse, summary="Upload one page")
def upsert_item(
    payload: ItemPayload,
    response: Response,
    user: CurrentUser,
    session: SessionDep,
) -> ItemResponse:
    """
    Create the user's item for this URL, or update the existing one.

    Uploading the same page again is safe, so clients can retry after any failure.

    Returns:
        The stored item, with status 201 if it is new and 200 otherwise.

    Raises:
        HTTPException: 413 if the page is larger than `MAX_ITEM_BYTES`.
    """
    if len(payload.model_dump_json(by_alias=True).encode()) > MAX_ITEM_BYTES:
        # A literal, because the name of this status constant differs between
        # Starlette versions.
        raise HTTPException(413, "This page is too large to sync.")

    item = _find_item(session, user.id, payload.url)
    if item is not None:
        _update_if_newer(session, item, payload)
        return _to_response(item)

    item = SavedItem(
        user_id=user.id,
        url=payload.url,
        title=payload.title,
        category=payload.category,
        category_label=payload.category_label,
        snapshot={},
        saved_at=to_stored_utc(payload.saved_at),
        updated_at=to_stored_utc(payload.updated_at),
    )
    _copy_payload(item, payload)
    session.add(item)
    try:
        session.commit()
    except IntegrityError:
        # Two browsers uploaded the same new page at once and the other one won
        # the insert, so treat this upload as an update of that row.
        session.rollback()
        existing = _find_item(session, user.id, payload.url)
        if existing is None:
            raise
        _update_if_newer(session, existing, payload)
        return _to_response(existing)

    session.refresh(item)
    response.status_code = status.HTTP_201_CREATED
    return _to_response(item)


@router.get("", response_model=ItemListResponse, summary="List the user's pages")
def list_items(
    user: CurrentUser,
    session: SessionDep,
    # `Query` declares the limits; FastAPI answers 422 outside of them.
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> ItemListResponse:
    """
    Return one page of the user's items, newest first.

    The ID is a second sort key, so items saved at the same moment keep a stable
    order and cannot appear twice across pages.
    """
    items = session.exec(
        select(SavedItem)
        .where(SavedItem.user_id == user.id)
        .order_by(SavedItem.saved_at.desc(), SavedItem.id)
        .offset(offset)
        .limit(limit)
    ).all()
    total = session.exec(
        select(func.count()).select_from(SavedItem).where(SavedItem.user_id == user.id)
    ).one()
    return ItemListResponse(items=[_to_response(item) for item in items], total=total)


@router.get(
    "/{item_id}/recipe",
    response_model=RecipeResponse,
    summary="Get the extracted recipe of a page",
)
def get_recipe(item_id: str, user: CurrentUser, session: SessionDep) -> RecipeResponse:
    """
    Return the stored extraction result of one of the user's items.

    Raises:
        HTTPException: 404 if the item does not exist or belongs to someone else.
            The same answer for both, so nobody can probe for other users' IDs.
    """
    item = _own_item(session, user.id, item_id)
    if not item.extraction_data:
        status_now, error_now = item.extraction_status, item.extraction_error
        return RecipeResponse(status=status_now, recipe=None, error=error_now)
    try:
        # Validate again on the way out: the stored JSON is camelCase, so
        # `model_validate` reads it through the aliases. The re-check matters when
        # the `Recipe` model changes later and an old stored row no longer fits.
        recipe = Recipe.model_validate(item.extraction_data)
    except ValidationError:
        message = "The stored recipe is outdated; save the page again."
        return RecipeResponse(status="failed", recipe=None, error=message)
    return RecipeResponse(status=item.extraction_status, recipe=recipe, error=None)


@router.get(
    "/{item_id}/export/mealie",
    response_class=Response,
    summary="Download a recipe as Mealie-compatible JSON",
)
def export_mealie_json(item_id: str, user: CurrentUser, session: SessionDep) -> Response:
    """
    Download one extracted recipe as schema.org/Recipe JSON.

    Mealie's recipe importer accepts this document (paste it into its HTML/JSON
    import, or let POST on this path send it). The file is only a derived format:
    the stored recipe is not changed.

    Raises:
        HTTPException: 404 for a missing or foreign item; 409 if the item has no
            usable extracted recipe (see `_recipe_for_export`).
    """
    item = _own_item(session, user.id, item_id)
    recipe = _recipe_for_export(item)
    body = mealie_recipe_json(recipe, source_url=item.url, tags=item.tags).encode("utf-8")
    return _attachment(body, "application/json", f"{_file_stem(recipe.name)}.mealie.json")


@router.get(
    "/{item_id}/export/csv",
    response_class=Response,
    summary="Download one recipe as CSV",
)
def export_recipe_csv(item_id: str, user: CurrentUser, session: SessionDep) -> Response:
    """
    Download one extracted recipe as CSV with exactly one data row.

    Raises:
        HTTPException: 404 for a missing or foreign item; 409 if the item has no
            usable extracted recipe.
    """
    item = _own_item(session, user.id, item_id)
    recipe = _recipe_for_export(item)
    body = render_recipe_csv(recipe, source_url=item.url, tags=item.tags).encode("utf-8")
    # `media_type="text/csv"` lets Starlette add `charset=utf-8` itself.
    return _attachment(body, "text/csv", f"{_file_stem(recipe.name)}.csv")


@router.post(
    "/{item_id}/export/mealie",
    response_model=MealiePushResponse,
    summary="Send a recipe to Mealie",
)
def send_recipe_to_mealie(
    item_id: str,
    user: CurrentUser,
    session: SessionDep,
    settings: SettingsDep,
) -> MealiePushResponse:
    """
    Send one extracted recipe to the Mealie instance configured on the server.

    This is a manual action from the web app, never part of saving or syncing a
    page. A failed push changes nothing in Pocket.

    Raises:
        HTTPException: 404 for a missing or foreign item; 409 without a usable
            recipe; 503 if Mealie is not configured; 502 if Mealie refuses the
            recipe or cannot be reached.
    """
    item = _own_item(session, user.id, item_id)
    recipe = _recipe_for_export(item)
    data = to_mealie_recipe(recipe, source_url=item.url, tags=item.tags)
    try:
        slug = push_recipe(settings, data, source_url=item.url)
    except MealieNotConfiguredError as error:
        raise HTTPException(503, str(error)) from error
    except MealieError as error:
        raise HTTPException(502, str(error)) from error
    return MealiePushResponse(slug=slug)

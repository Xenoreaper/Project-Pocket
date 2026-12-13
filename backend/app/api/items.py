"""
Synced page endpoints under /api/items.

The extension uploads one page per request. That keeps retries simple: if a sync
stops halfway, the pages already uploaded stay done. Every query filters by the
logged-in user, which is what keeps pockets private.
"""

import re
import string
from collections.abc import Callable
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import AwareDatetime, Field, ValidationError
from sqlalchemy import func, literal, or_
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.api.schemas import ApiModel
from app.auth import CurrentUser, SessionDep
from app.config import Settings, get_settings
from app.exporters.mealie import mealie_recipe_json, to_mealie_recipe
from app.exporters.mealie_client import MealieError, MealieNotConfiguredError, push_recipe
from app.exporters.recipe_csv import render_recipe_csv
from app.extraction.base import STATUS_DONE, STATUS_FAILED, STATUS_OK
from app.extraction.recipe import Recipe, clean_manual_recipe
from app.extraction.summary import RecipeSource, recipe_summary
from app.extraction.worker import reset_extraction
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
    # "pending" (queued or being extracted), "ok", "failed", "not_applicable" or
    # "done" (the user edited the recipe and so confirmed it); null for items saved
    # before extraction existed (the server queues those).
    # The recipe itself is large, so it has its own endpoint below.
    extraction_status: str | None
    # A small summary for the list badge (issue #50), computed from the stored recipe
    # so the list need not load recipes. Only set for status "ok" / "done":
    # where the recipe came from, and what is missing ("no_steps", "no_ingredients",
    # "missing_amounts"; see app/extraction/summary.py).
    recipe_source: RecipeSource | None
    recipe_problems: list[str]
    # The short reason of a failed extraction (null for every other status).
    extraction_error: str | None


class ItemUpdate(ApiModel):
    """
    Body of PATCH /api/items/{id}: the fields a user may edit in the web app.

    Both are optional; a field that is left out stays unchanged. The limits are the
    same as in `ItemPayload`.
    """

    tags: list[Annotated[str, Field(max_length=40)]] | None = Field(default=None, max_length=20)
    note: str | None = Field(default=None, max_length=5_000)


class RecipeResponse(ApiModel):
    """
    The extraction result of one item (GET /api/items/{id}/recipe).

    A separate endpoint, not a field of `ItemResponse`: recipes are big, and list
    pages should stay small. The web app asks for a recipe only when it shows one.
    """

    status: str | None
    # Set only if `status` is "ok" or "done".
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
    recipe_source, recipe_problems = recipe_summary(item.extraction_status, item.extraction_data)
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
        recipe_source=recipe_source,
        recipe_problems=recipe_problems,
        extraction_error=item.extraction_error if item.extraction_status == STATUS_FAILED else None,
    )


def _owned_item(session: Session, user_id: str, item_id: str) -> SavedItem:
    """
    Return the user's item with this ID.

    Raises:
        HTTPException: 404 if it does not exist or belongs to someone else. The same
            answer for both, so nobody can probe for other users' IDs.
    """
    item = session.exec(
        select(SavedItem).where(SavedItem.id == item_id, SavedItem.user_id == user_id)
    ).first()
    if item is None:
        raise HTTPException(404, "Item not found.")
    return item


def _find_item(session: Session, user_id: str, url: str) -> SavedItem | None:
    """Find a user's item by URL. Items of other users are never returned."""
    return session.exec(
        select(SavedItem).where(SavedItem.user_id == user_id, SavedItem.url == url)
    ).first()


def _recipe_for_export(item: SavedItem) -> Recipe:
    """
    Return the stored recipe of an item, or refuse the export with a clear error.

    Raises:
        HTTPException: 409 if the item has no extracted recipe, or if the stored
            JSON no longer fits the current `Recipe` model.
    """
    # "ok" = extracted by the script/LLM, "done" = confirmed or edited by the user.
    if item.extraction_status not in (STATUS_OK, STATUS_DONE) or not item.extraction_data:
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
    # Queue extraction for every accepted version, so the result always matches
    # the stored snapshot. The extraction itself (maybe a slow LLM call) happens
    # later in the background worker; the upload answers at once. Categories
    # without a plugin become "not_applicable" right here.
    # Exception: a recipe the user edited ("done") is protected (ADR 0009). The page's
    # other fields above still update, but the confirmed recipe stays.
    if item.extraction_status != STATUS_DONE:
        reset_extraction(item)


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


# Sort orders of the list. The ID is always the last sort key, so items with the
# same date or title keep a stable order and cannot appear twice across pages.
SortOrder = Literal["newest", "oldest", "title"]


def _tag_exists(condition_for: Callable[[Any], Any]) -> Any:
    """
    Build "this item has a tag for which the condition holds".

    `json_each` is SQLite's function that turns a JSON array (our `tags` column)
    into rows, one per tag, so the database can compare tags one by one. It is
    correlated to the outer `saved_items` row automatically.
    """
    tag_rows = func.json_each(SavedItem.tags).table_valued("value")
    return select(literal(1)).select_from(tag_rows).where(condition_for(tag_rows.c.value)).exists()


# SQLite's lower() folds only A-Z. Folding the search text the same way in Python
# keeps both sides equal, so a typed or offered value like "Ärger" always matches
# itself (it just does not match "ärger"; accepted, see `_filtered`).
_ASCII_LOWER = str.maketrans(string.ascii_uppercase, string.ascii_lowercase)


def _filtered(
    query: Any,
    user_id: str,
    q: str | None,
    category: str | None,
    tag: str | None,
) -> Any:
    """
    Add the user filter and the optional search/category/tag filters to a query.

    Used for both the page and the total, so "total" always counts what the
    filters match (paging controls stay correct). All filters combine with AND.
    Case-insensitivity uses SQLite's `lower()`, which only folds ASCII letters:
    "Apfel" matches "apfel", but "Ärger" does not match "ärger". Accepted for now.
    """
    query = query.where(SavedItem.user_id == user_id)
    if category:
        query = query.where(SavedItem.category == category)
    if tag:
        # Exact tag, ignoring case (a tag select offers whole tags, not fragments).
        wanted = tag.translate(_ASCII_LOWER)
        query = query.where(_tag_exists(lambda value: func.lower(value) == wanted))
    if q:
        # `contains(..., autoescape=True)` escapes % and _ so they are searched
        # literally instead of acting as wildcards.
        needle = q.translate(_ASCII_LOWER)
        query = query.where(
            or_(
                func.lower(SavedItem.title).contains(needle, autoescape=True),
                func.lower(SavedItem.url).contains(needle, autoescape=True),
                func.lower(SavedItem.note).contains(needle, autoescape=True),
                _tag_exists(lambda value: func.lower(value).contains(needle, autoescape=True)),
            )
        )
    return query


@router.get("", response_model=ItemListResponse, summary="List the user's pages")
def list_items(
    user: CurrentUser,
    session: SessionDep,
    # `Query` declares the limits; FastAPI answers 422 outside of them.
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    # New in #8; all optional, so older clients get the unchanged answer.
    q: Annotated[str | None, Query(max_length=200)] = None,
    category: Annotated[str | None, Query(max_length=100)] = None,
    tag: Annotated[str | None, Query(max_length=40)] = None,
    sort: SortOrder = "newest",
) -> ItemListResponse:
    """
    Return one page of the user's items.

    Filtering and sorting happen in the database, not in the browser, so paging
    stays correct: `total` counts all matches, not only the loaded page.

    Args:
        q: search text, matched (case-insensitive) in title, URL, note and tags.
        category: only items of this category ID.
        tag: only items with this tag (case-insensitive, whole tag).
        sort: "newest" (default), "oldest" (by saved date) or "title" (A to Z).
    """
    order = {
        "newest": (SavedItem.saved_at.desc(), SavedItem.id),
        "oldest": (SavedItem.saved_at.asc(), SavedItem.id),
        "title": (func.lower(SavedItem.title), SavedItem.id),
    }[sort]
    items = session.exec(
        _filtered(select(SavedItem), user.id, q, category, tag)
        .order_by(*order)
        .offset(offset)
        .limit(limit)
    ).all()
    total = session.exec(
        _filtered(select(func.count()).select_from(SavedItem), user.id, q, category, tag)
    ).one()
    return ItemListResponse(items=[_to_response(item) for item in items], total=total)


class CategoryFacet(ApiModel):
    """One category the user has items in."""

    id: str
    label: str


class FacetsResponse(ApiModel):
    """The values the web app's filter selects offer (GET /api/items/facets)."""

    categories: list[CategoryFacet]
    tags: list[str]


@router.get("/facets", response_model=FacetsResponse, summary="Categories and tags in use")
def get_facets(user: CurrentUser, session: SessionDep) -> FacetsResponse:
    """
    Return the categories and tags of the user's items, for the filter selects.

    Custom categories exist only in the extension, so the web app cannot know
    them; this lists what the user actually has. Tags are de-duplicated ignoring
    case (the first spelling wins) and sorted alphabetically. The full scan of
    the user's rows is deliberate: a personal pocket holds few items.
    """
    rows = session.exec(
        select(SavedItem.category, SavedItem.category_label, SavedItem.tags).where(
            SavedItem.user_id == user.id
        )
    ).all()
    categories: dict[str, str] = {}
    tags: dict[str, str] = {}
    for category_id, label, item_tags in rows:
        categories.setdefault(category_id, label)
        for item_tag in item_tags:
            tags.setdefault(item_tag.lower(), item_tag)
    return FacetsResponse(
        categories=[
            CategoryFacet(id=cid, label=label)
            for cid, label in sorted(categories.items(), key=lambda pair: pair[1].lower())
        ],
        tags=[tags[key] for key in sorted(tags)],
    )


@router.post(
    "/{item_id}/extract",
    response_model=ItemResponse,
    summary="Extract a page again",
)
def extract_again(
    item_id: str,
    user: CurrentUser,
    session: SessionDep,
    # Off by default, so an old client can never discard an edit by accident.
    discard_edit: Annotated[bool, Query()] = False,
) -> ItemResponse:
    """
    Queue one of the user's items for extraction again (e.g. after a failure).

    Returns at once; the background worker does the work. The item is "pending"
    until it is done, so clients can poll `GET /api/items`.

    A recipe the user edited ("done") is protected: the request is refused with 409
    unless `discard_edit=true` says the edit may be thrown away.

    Raises:
        HTTPException: 404 if the item does not exist or belongs to someone else
            (the same answer as `get_recipe`); 409 for a "done" item without
            `discard_edit`.
    """
    item = _owned_item(session, user.id, item_id)
    if item.extraction_status == STATUS_DONE and not discard_edit:
        raise HTTPException(
            409,
            "This recipe was edited by you. Extracting again would replace your changes; "
            "confirm that you want to discard them.",
        )
    reset_extraction(item)
    session.add(item)
    session.commit()
    session.refresh(item)
    return _to_response(item)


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
    item = _owned_item(session, user.id, item_id)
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
    item = _owned_item(session, user.id, item_id)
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
    item = _owned_item(session, user.id, item_id)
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
    item = _owned_item(session, user.id, item_id)
    recipe = _recipe_for_export(item)
    data = to_mealie_recipe(recipe, source_url=item.url, tags=item.tags)
    try:
        slug = push_recipe(settings, data, source_url=item.url)
    except MealieNotConfiguredError as error:
        raise HTTPException(503, str(error)) from error
    except MealieError as error:
        raise HTTPException(502, str(error)) from error
    return MealiePushResponse(slug=slug)


@router.patch("/{item_id}", response_model=ItemResponse, summary="Edit tags and note")
def update_item(
    item_id: str, payload: ItemUpdate, user: CurrentUser, session: SessionDep
) -> ItemResponse:
    """
    Change the tags and/or the note of one of the user's items.

    Tags are trimmed, empty ones dropped and duplicates (ignoring case) removed.
    `updated_at` is set to now: the edit counts as the newest version of the page, so
    an older upload from the extension cannot overwrite it ("the most recent edit
    wins", like `_update_if_newer`). The extraction status is not touched.

    Raises:
        HTTPException: 404 if the item does not exist or belongs to someone else.
    """
    item = _owned_item(session, user.id, item_id)
    if payload.tags is not None:
        seen: set[str] = set()
        tags: list[str] = []
        for raw in payload.tags:
            tag = raw.strip()
            if tag and tag.lower() not in seen:
                seen.add(tag.lower())
                tags.append(tag)
        item.tags = tags
    if payload.note is not None:
        item.note = payload.note
    item.updated_at = utc_now()
    session.add(item)
    session.commit()
    session.refresh(item)
    return _to_response(item)


@router.delete(
    "/{item_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete one page",
)
def delete_item(item_id: str, user: CurrentUser, session: SessionDep) -> Response:
    """
    Delete one of the user's items for good (issue #19).

    The extension calls this at its next sync after the user deleted a synced page.
    The rule is simple: the delete wins, even if the item was edited on the server in
    the meantime (status "done", tags or note changed in the web app). The user
    deleted the page on purpose, and the item has no other copy to protect.

    The extension treats 404 as "already gone", so deleting twice is harmless.

    Raises:
        HTTPException: 404 if the item does not exist or belongs to someone else.
    """
    item = _owned_item(session, user.id, item_id)
    session.delete(item)
    session.commit()
    # 204 has no body; returning a bare Response keeps FastAPI from adding "null".
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/{item_id}/recipe",
    response_model=RecipeResponse,
    summary="Save an edited recipe",
)
def put_recipe(
    item_id: str, recipe: Recipe, user: CurrentUser, session: SessionDep
) -> RecipeResponse:
    """
    Store a recipe the user edited or wrote by hand, and mark it "done".

    The body is the `Recipe` model, so FastAPI already answers 422 for wrong types
    or an empty name; `clean_manual_recipe` adds the checks for typed text. It works
    for every status, so a failed item can get a hand-written recipe. "done" means
    the user confirmed it: uploads, the worker and "extract again" leave it alone
    (ADR 0009).

    Raises:
        HTTPException: 404 if the item does not exist or belongs to someone else;
            409 if its category is not "recipes"; 413 if the recipe is too large;
            422 with a readable message for invalid content.
    """
    item = _owned_item(session, user.id, item_id)
    if item.category != "recipes":
        raise HTTPException(409, "Only pages in the category Recipes can have a recipe.")
    if len(recipe.model_dump_json(by_alias=True).encode()) > MAX_ITEM_BYTES:
        raise HTTPException(413, "This recipe is too large.")
    try:
        cleaned = clean_manual_recipe(recipe)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    item.extraction_status = STATUS_DONE
    item.extraction_data = cleaned.model_dump(by_alias=True)
    item.extraction_error = None
    item.extraction_attempts = None
    item.extraction_next_attempt_at = None
    session.add(item)
    session.commit()
    session.refresh(item)
    return RecipeResponse(status=item.extraction_status, recipe=cleaned, error=None)

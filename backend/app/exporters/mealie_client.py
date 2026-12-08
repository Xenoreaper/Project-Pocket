"""
Manual Mealie push.

The web app has a "Send to Mealie" button. This module performs the one network
call that button needs: hand the schema.org/Recipe JSON to Mealie's importer.
It is deliberately separate from `mealie.py` (the pure format conversion), so
the format tests never need a network library.

Mealie's route and payload are documented in its source:
`POST /api/recipes/create/html-or-json` with `{"data": "<JSON string>", "url": "..."}`
returns the slug of the new recipe. A Mealie API token goes in the standard
`Authorization: Bearer` header.

The instance URL and the token come from the environment (never the repo). See
`Settings.mealie_url` / `Settings.mealie_token` and `.env.example`.
"""

import json
from typing import Any

import httpx

from app.config import Settings

# Mealie may download and scrape an image while importing; 30 seconds is enough
# for a normal recipe and short enough not to block a web request forever.
MEALIE_TIMEOUT_SECONDS = 30.0


class MealieError(Exception):
    """A push failed for a reason the user may see; the message is safe to show."""


class MealieNotConfiguredError(MealieError):
    """The server has no Mealie URL/token, so the push cannot be attempted."""


def _error_message(response: httpx.Response) -> str:
    """
    Turn a Mealie error response into a short, safe message.

    Mealie sends `{"detail": {"message": "..."}}` for its own errors and
    `{"detail": "..."}` for plain FastAPI errors. The response body itself is
    never echoed, because it could contain instance details or HTML.
    """
    try:
        body = response.json()
    except ValueError:
        return f"Mealie answered with HTTP {response.status_code}."

    detail = body.get("detail") if isinstance(body, dict) else None
    if isinstance(detail, dict):
        message = detail.get("message")
        if isinstance(message, str) and message:
            return f"Mealie refused the recipe: {message}"
    if isinstance(detail, str) and detail:
        return f"Mealie refused the recipe: {detail}"
    return f"Mealie answered with HTTP {response.status_code}."


def push_recipe(
    settings: Settings,
    recipe: dict[str, Any],
    *,
    source_url: str | None = None,
    transport: httpx.BaseTransport | None = None,
) -> str:
    """
    Send one schema.org/Recipe object to Mealie and return the new recipe slug.

    Args:
        settings: the backend settings with `mealie_url` and `mealie_token`.
        recipe: the object from `mealie.to_mealie_recipe`.
        source_url: the original page, so Mealie can store it as the source link.
        transport: only for tests (`httpx.MockTransport`); production leaves it
            None and uses the real network.

    Returns:
        Mealie's slug of the created recipe, e.g. "tomato-soup".

    Raises:
        MealieNotConfiguredError: if the URL or token is missing.
        MealieError: if Mealie cannot be reached or refuses the recipe.
    """
    if not settings.mealie_enabled:
        raise MealieNotConfiguredError("Mealie is not configured on this server.")

    payload: dict[str, Any] = {
        # Mealie expects the recipe as a JSON *string*, not as a nested object.
        "data": json.dumps(recipe, ensure_ascii=False),
        # Turn our recipe keywords into Mealie tags when Mealie knows them.
        "includeTags": True,
        # We do not export a Mealie category, so there is nothing to create.
        "includeCategories": False,
    }
    if source_url:
        payload["url"] = source_url

    try:
        # A context manager closes the connection pool even when the request
        # fails; the timeout bounds a slow or hanging Mealie instance.
        with httpx.Client(transport=transport, timeout=MEALIE_TIMEOUT_SECONDS) as client:
            response = client.post(
                f"{settings.mealie_api_base}/recipes/create/html-or-json",
                json=payload,
                headers={"Authorization": f"Bearer {settings.mealie_token}"},
            )
    except httpx.HTTPError as error:
        # Network errors, DNS failures and timeouts all end up here.
        raise MealieError("Mealie could not be reached.") from error

    if not response.is_success:
        raise MealieError(_error_message(response))

    try:
        slug = response.json()
    except ValueError as error:
        raise MealieError("Mealie sent an unexpected answer.") from error
    # Mealie's route is declared as `response_model=str`, so a valid answer is a
    # bare JSON string. An empty slug would be useless in the UI.
    if not isinstance(slug, str) or not slug:
        raise MealieError("Mealie sent an unexpected answer.")
    return slug

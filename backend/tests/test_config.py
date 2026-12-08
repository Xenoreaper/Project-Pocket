"""
Tests for the settings loader.

These tests prove that configuration really comes from the environment and
that the CORS string is split correctly. They never read the developer's local
.env (we pass `_env_file=None`), so results are reproducible.
"""

from app.config import Settings


def test_defaults_are_development_safe() -> None:
    """Without any environment variables the app runs locally with SQLite."""
    settings = Settings(_env_file=None)

    assert settings.environment == "development"
    assert settings.database_url.startswith("sqlite:///")
    assert settings.app_version == "0.1.0"


def test_environment_variables_override_defaults(monkeypatch) -> None:
    """POCKET_* variables take precedence over the built-in defaults."""
    monkeypatch.setenv("POCKET_APP_VERSION", "9.9.9")
    monkeypatch.setenv("POCKET_ENVIRONMENT", "test")

    settings = Settings(_env_file=None)

    assert settings.app_version == "9.9.9"
    assert settings.environment == "test"


def test_cors_origins_are_split_and_trimmed() -> None:
    """Comma-separated origins become a clean list for the middleware."""
    settings = Settings(
        _env_file=None,
        cors_origins="http://localhost:5173, http://localhost:3000,",
    )

    assert settings.cors_origin_list == [
        "http://localhost:5173",
        "http://localhost:3000",
    ]


def test_mealie_is_disabled_by_default() -> None:
    """Without URL and token the push action is off; downloads still work."""
    settings = Settings(_env_file=None)

    assert settings.mealie_enabled is False


def test_mealie_api_base_accepts_the_common_url_forms() -> None:
    """Copying the URL with a trailing slash or with /api must both work."""
    base = "https://mealie.example.org"

    for url in (base, f"{base}/", f"{base}/api", f"{base}/api/"):
        settings = Settings(_env_file=None, mealie_url=url, mealie_token="secret")
        assert settings.mealie_api_base == f"{base}/api"


def test_mealie_needs_both_url_and_token() -> None:
    """A forgotten half of the pair is refused at startup, not on first use."""
    import pytest

    with pytest.raises(ValueError, match="POCKET_MEALIE_URL"):
        Settings(_env_file=None, mealie_url="https://mealie.example.org")
    with pytest.raises(ValueError, match="POCKET_MEALIE_URL"):
        Settings(_env_file=None, mealie_token="secret")


def test_mealie_url_must_be_absolute() -> None:
    """A URL without a scheme would become a relative httpx URL."""
    import pytest

    with pytest.raises(ValueError, match="http"):
        Settings(_env_file=None, mealie_url="mealie.example.org", mealie_token="secret")

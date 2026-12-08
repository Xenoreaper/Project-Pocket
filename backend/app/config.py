"""
Application settings.

All configuration comes from environment variables (12-factor style) and is
validated by pydantic-settings. Every variable uses the `POCKET_` prefix, e.g.
`POCKET_DATABASE_URL`. Defaults are safe for local development; production
values are injected by docker-compose (see .env.example).

No secrets are hard-coded. When API keys are added later, they belong in the
git-ignored `.env` file only.
"""

from functools import lru_cache
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app import __version__


class Settings(BaseSettings):
    """
    Typed view of the backend configuration.

    Pydantic reads the attributes below from environment variables and casts
    them to the declared type (so `POCKET_ENVIRONMENT=production` becomes a
    string, a truthy env value would become a bool, and so on).
    """

    # `env_prefix` means a field named `database_url` is filled from
    # POCKET_DATABASE_URL. `env_file` also reads a local `.env` file, which is
    # convenient when running the backend outside Docker.
    model_config = SettingsConfigDict(
        env_prefix="POCKET_",
        env_file=".env",
        env_file_encoding="utf-8",
        # Ignore unrelated variables in .env (e.g. WEB_PORT used by Compose).
        extra="ignore",
        case_sensitive=False,
    )

    app_name: str = "Project Pocket"
    app_version: str = __version__
    environment: str = "development"

    # SQLite by default: zero setup for development. Docker overrides this
    # with an absolute path inside the mounted data volume.
    database_url: str = "sqlite:///./data/pocket.db"

    # Comma-separated list, parsed by `cors_origin_list`. A string (instead of
    # a list) keeps .env files readable and avoids JSON-in-env quoting.
    cors_origins: str = "http://localhost:5173,http://localhost:3000"

    # Local accounts. Closing registration matters on a publicly reachable
    # server; it does not affect existing accounts or Keycloak users.
    allow_registration: bool = True
    # `ge=1` rejects a zero or negative lifetime when the app starts.
    token_lifetime_days: int = Field(default=30, ge=1)

    # Optional Keycloak login. Leaving both values empty disables it.
    # Issuer example: http://localhost:8080/realms/pocket
    oidc_issuer: str = ""
    oidc_client_id: str = ""
    # Only needed when the backend reaches Keycloak under another address than
    # the browser does, e.g. inside Docker, where "localhost" is the container.
    oidc_jwks_url: str = ""

    # Which external directory users log in with. "keycloak" is the default and
    # only takes effect once the OIDC values above are set; until then Pocket
    # uses its own local accounts. "ldap" replaces both: every login is checked
    # against the LDAP server below. `Literal` rejects any other value at startup.
    auth_provider: Literal["keycloak", "ldap"] = "keycloak"

    # LDAP login (only read when auth_provider is "ldap").
    # Example: ldaps://ldap.example.org:636
    ldap_url: str = ""
    # Encrypt a plain ldap:// connection with StartTLS before sending passwords.
    ldap_start_tls: bool = False
    # Service account used to look a user up. Empty means an anonymous search.
    ldap_bind_dn: str = ""
    ldap_bind_password: str = ""  # SECRET: only in .env, never in the repo
    # Where users live, e.g. ou=people,dc=example,dc=org
    ldap_user_base_dn: str = ""
    # How to find a user; {username} is replaced with the escaped login name.
    ldap_user_filter: str = "(uid={username})"
    # Attribute that identifies a user for good. `uid` works everywhere; a
    # rename-proof choice is entryUUID (OpenLDAP) or objectGUID (Active Directory).
    ldap_id_attribute: str = "uid"
    ldap_display_name_attribute: str = "cn"

    # Manual Mealie export from the web app. Both values are empty by default,
    # which disables the "Send to Mealie" button's backend call. The URL is the
    # instance root, e.g. https://mealie.example.org (with or without "/api").
    mealie_url: str = ""
    # SECRET: a Mealie API token from the user's Mealie settings. Never in the repo.
    mealie_token: str = ""

    # Optional LLM fallback for extraction. Empty = off (the default): pages
    # without schema.org data then simply stay "failed". With "openai-compatible",
    # the page text is sent to the host below (OpenAI, Ollama, GWDG, ...).
    llm_provider: Literal["", "openai-compatible"] = ""
    # Example: https://api.openai.com/v1 or http://ollama:11434/v1
    llm_base_url: str = ""
    llm_model: str = ""
    llm_api_key: str = ""  # SECRET: only in .env, never in the repo
    # `gt=0` rejects zero or negative timeouts at startup.
    llm_timeout_seconds: float = Field(default=60, gt=0)

    # Background extraction (app/extraction/worker.py). The upload only queues a
    # page; a worker thread started with the app extracts it. Switching it off
    # leaves new items "pending" forever (useful for debugging and for tests).
    extraction_worker_enabled: bool = True
    # How often the worker looks for new "pending" items when it has nothing to do.
    extraction_poll_seconds: float = Field(default=2, gt=0)
    # Delay before the first retry of a failed LLM request; it doubles each time
    # (30 s, then 60 s). Three attempts in total, see `MAX_ATTEMPTS` in the worker.
    extraction_retry_base_seconds: float = Field(default=30, gt=0)

    @model_validator(mode="after")
    def _check_llm_settings(self) -> "Settings":
        """Refuse an LLM setup that cannot work, when the app starts."""
        if not self.llm_provider:
            return self
        if not self.llm_base_url or not self.llm_model:
            raise ValueError("POCKET_LLM_PROVIDER needs POCKET_LLM_BASE_URL and POCKET_LLM_MODEL.")
        # Only http(s): urllib would also open file:// URLs.
        if not self.llm_base_url.startswith(("http://", "https://")):
            raise ValueError("POCKET_LLM_BASE_URL must start with http:// or https://.")
        return self

    @model_validator(mode="after")
    def _check_oidc_settings(self) -> "Settings":
        """
        Refuse half-finished Keycloak settings when the app starts.

        Without this check, a forgotten client ID would silently turn Keycloak
        login off, and the mistake would only show up as failing logins.
        """
        if bool(self.oidc_issuer) != bool(self.oidc_client_id):
            raise ValueError("Set POCKET_OIDC_ISSUER and POCKET_OIDC_CLIENT_ID together.")
        return self

    @model_validator(mode="after")
    def _check_ldap_settings(self) -> "Settings":
        """
        Refuse an LDAP setup that cannot work, when the app starts.

        Choosing LDAP without a server would otherwise leave nobody able to log
        in, and a filter without the placeholder would match the same entry for
        every login name.
        """
        if self.auth_provider != "ldap":
            return self
        if not self.ldap_url or not self.ldap_user_base_dn:
            raise ValueError(
                "POCKET_AUTH_PROVIDER=ldap needs POCKET_LDAP_URL and POCKET_LDAP_USER_BASE_DN."
            )
        if "{username}" not in self.ldap_user_filter:
            raise ValueError("POCKET_LDAP_USER_FILTER must contain {username}.")
        if bool(self.ldap_bind_dn) != bool(self.ldap_bind_password):
            raise ValueError("Set POCKET_LDAP_BIND_DN and POCKET_LDAP_BIND_PASSWORD together.")
        return self

    @model_validator(mode="after")
    def _check_mealie_settings(self) -> "Settings":
        """
        Refuse a half-configured Mealie export, and a URL that is not http(s).

        Without the pair check, a forgotten token would turn the "Send to Mealie"
        button into a confusing 503. The scheme check keeps a typo such as
        "mealie.example.org" from becoming a relative URL inside httpx.
        """
        if bool(self.mealie_url) != bool(self.mealie_token):
            raise ValueError("Set POCKET_MEALIE_URL and POCKET_MEALIE_TOKEN together.")
        if self.mealie_url and not self.mealie_url.startswith(("http://", "https://")):
            raise ValueError("POCKET_MEALIE_URL must start with http:// or https://.")
        return self

    @property
    def mealie_enabled(self) -> bool:
        """Return whether a manual Mealie push is configured."""
        return bool(self.mealie_url and self.mealie_token)

    @property
    def mealie_api_base(self) -> str:
        """
        Return the Mealie API root, e.g. "https://mealie.example.org/api".

        Accepts the instance URL with or without a trailing slash and with or
        without "/api", because both are easy to copy from a browser.
        """
        base = self.mealie_url.strip().rstrip("/")
        if base.endswith("/api"):
            base = base[: -len("/api")]
        return f"{base}/api"

    @property
    def ldap_enabled(self) -> bool:
        """Return whether logins are checked against LDAP."""
        return self.auth_provider == "ldap"

    @property
    def oidc_enabled(self) -> bool:
        """Return whether Keycloak login is configured and selected."""
        return self.auth_provider == "keycloak" and bool(self.oidc_issuer and self.oidc_client_id)

    @property
    def active_auth_provider(self) -> Literal["local", "keycloak", "ldap"]:
        """Return what clients should offer: "local" means Pocket's own accounts only."""
        if self.ldap_enabled:
            return "ldap"
        return "keycloak" if self.oidc_enabled else "local"

    @property
    def oidc_issuer_normalized(self) -> str:
        """
        Return the issuer without a trailing slash.

        Keycloak writes the issuer into every token without one, and the check
        compares the exact string.
        """
        return self.oidc_issuer.rstrip("/")

    @property
    def oidc_jwks_endpoint(self) -> str:
        """Return the URL of Keycloak's public signing keys (JWKS)."""
        return self.oidc_jwks_url or f"{self.oidc_issuer_normalized}/protocol/openid-connect/certs"

    @property
    def cors_origin_list(self) -> list[str]:
        """
        Split `cors_origins` into a clean list for FastAPI's CORS middleware.

        Empty entries (e.g. from a trailing comma) are dropped so a typo in
        .env does not produce an invalid origin.
        """
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    """
    Return the process-wide settings object.

    `lru_cache` makes this a cheap singleton: environment variables are read
    once, and tests can call `get_settings.cache_clear()` after changing them.
    """
    return Settings()

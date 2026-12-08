"""
LLM integration package.

LLM calls are a *fallback* for extraction, never a requirement: the extension
and the cheap script-based extractors must keep working without any API key.
The provider is off unless `POCKET_LLM_PROVIDER` is set.

Providers implement the `LLMProvider` protocol from `app.llm.base`.
"""

from app.config import get_settings
from app.llm.base import LLMProvider
from app.llm.openai_compatible import OpenAICompatibleProvider


def get_llm_provider() -> LLMProvider | None:
    """
    Build the configured provider, or return None when the fallback is off.

    Settings were validated at startup, so a set provider has a URL and a model.
    """
    settings = get_settings()
    if settings.llm_provider == "openai-compatible":
        return OpenAICompatibleProvider(
            base_url=settings.llm_base_url,
            model=settings.llm_model,
            api_key=settings.llm_api_key,
            timeout=settings.llm_timeout_seconds,
        )
    return None

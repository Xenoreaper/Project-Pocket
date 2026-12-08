"""
LLM provider for any OpenAI-compatible chat completions API.

The same HTTP shape (`POST {base_url}/chat/completions`) is spoken by OpenAI, by
Ollama (`http://host:11434/v1`) and by the university's GWDG endpoint, so one small
class covers all of them. Only the standard library (`urllib`) is used: no new
dependency for one JSON POST.

Privacy: the prompt contains the text of the saved page, so it is sent to the
host in `POCKET_LLM_BASE_URL`.
"""

import json
import urllib.request
from typing import Any


class LLMError(Exception):
    """Raised when the LLM host cannot be reached or answers in an unexpected way."""


class OpenAICompatibleProvider:
    """Calls `{base_url}/chat/completions` and returns the first answer's text."""

    name = "openai-compatible"

    def __init__(self, base_url: str, model: str, api_key: str = "", timeout: float = 60) -> None:
        """
        Args:
            base_url: e.g. "https://api.openai.com/v1"; a trailing slash is ignored.
            model: model name the host knows, e.g. "gpt-4o-mini" or "llama3.1".
            api_key: sent as bearer token; empty for hosts without one (Ollama).
            timeout: seconds to wait for the host; protects the upload request.
        """
        self.url = base_url.rstrip("/") + "/chat/completions"
        self.model = model
        self.api_key = api_key
        self.timeout = timeout

    def complete(self, prompt: str) -> str:
        """
        Send `prompt` as one user message and return the model's reply text.

        Raises:
            LLMError: on network errors, timeouts, HTTP errors or a reply without text.
        """
        body = json.dumps(
            {
                "model": self.model,
                "messages": [{"role": "user", "content": prompt}],
                # 0 = as deterministic as possible, which suits data extraction.
                "temperature": 0,
            }
        ).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        request = urllib.request.Request(self.url, data=body, headers=headers, method="POST")
        try:
            # The URL comes from our own settings (validated to be http/https), not from users.
            with urllib.request.urlopen(request, timeout=self.timeout) as response:  # noqa: S310
                payload: Any = json.loads(response.read())
            content = payload["choices"][0]["message"]["content"]
        except Exception as error:
            # URLError, HTTPError, timeout, bad JSON, missing keys: one clear type.
            # The message names the error class only; it never contains the API key.
            raise LLMError(f"LLM request failed ({type(error).__name__}).") from error
        if not isinstance(content, str):
            raise LLMError("LLM reply has no text content.")
        return content

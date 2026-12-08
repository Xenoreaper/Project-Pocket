# ADR 0005 — LLM fallback for extraction

- **Status:** accepted
- **Date:** 2026-12-08
- **Deciders:** Project Pocket team (2 people)

## Context

Many recipe pages have no schema.org Recipe, so script-based extraction (ADR 0004) fails.
AGENTS.md section 6 allows an LLM only as a fallback, validated like every other result, and never
required for tests.

## Decision

1. **One provider class for the OpenAI-compatible chat completions API**
   (`app/llm/openai_compatible.py`). OpenAI, Ollama and the university's GWDG endpoint speak it, so
   one class covers all of them. The interface stays the synchronous `complete(prompt) -> str`.
2. **Standard library `urllib`, no new dependency.** It is one JSON POST; an SDK or `httpx` (dev-only
   so far) would add a dependency for no gain.
3. **Off by default**: `POCKET_LLM_PROVIDER` empty. Settings are validated at startup (URL and model
   required, http/https only). `POCKET_LLM_API_KEY` lives in `.env` only.
4. **Only for the category `recipes`, only after the script failed.** The page text (at most 20 000
   characters) is sent. The answer is parsed defensively (markdown fences, chatter) and runs through
   the same `recipe_from_node` and `Recipe` model as JSON-LD. Invalid output is stored as `failed`
   with a reason, never as a recipe.
5. **Marker `Recipe.source`** (`script` or `llm`), stored inside `extraction_data`: no database
   migration. Exposed in the API so the UI and exports can flag LLM recipes.
6. **Synchronous**, like the rest of extraction, with a timeout (default 60 s).

## Consequences

- Privacy: with the fallback on, page text leaves the server for the configured host. Documented in
  the README; the humans choose the host.
- Risk: a slow host delays `POST /api/items` by up to the timeout. A background queue is the next
  step if this hurts (it was already named in ADR 0004).
- The LLM can invent details; `source: "llm"` lets clients tell the user to check the recipe.

## Alternatives considered

- **Vendor SDKs per provider** — more code and dependencies; the compatible API covers our hosts.
- **A `source` database column** — needs a migration for something JSON already carries.

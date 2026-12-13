"""
FastAPI application factory.

`create_app()` builds a configured app instance. Tests call it directly, while
uvicorn imports the module-level `app` object (`uvicorn app.main:app`). Using a
factory instead of configuring a global app makes tests independent: each test
can create a fresh app with different settings.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.auth import router as auth_router
from app.api.health import router as health_router
from app.api.items import router as items_router
from app.api.shopping_list import router as shopping_list_router
from app.config import get_settings
from app.db import engine
from app.extraction.worker import ExtractionWorker


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """
    Start the extraction worker with the app and stop it on shutdown.

    FastAPI runs the code before `yield` once at startup and the code after it at
    shutdown. Tests that use `TestClient(app)` without a `with` block never run it,
    so they get no background thread.
    """
    settings = get_settings()
    worker: ExtractionWorker | None = None
    if settings.extraction_worker_enabled:
        worker = ExtractionWorker(engine, settings.extraction_poll_seconds)
        worker.start()
    try:
        yield
    finally:
        if worker is not None:
            worker.stop()


def create_app() -> FastAPI:
    """
    Create and configure the FastAPI application.

    Returns:
        A FastAPI instance with CORS and the /api routes mounted.
    """
    settings = get_settings()

    app = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description="Project Pocket backend: accounts and synced pages.",
        lifespan=lifespan,
    )

    # CORS lets browser code on another origin (extension, Vite dev server)
    # call this API. In production the web app is served through nginx on the
    # same origin, so no CORS is needed there. We never use "*" together with
    # credentials; the default list is explicit and comes from .env.
    allowed_origins = settings.cors_origin_list
    if allowed_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=allowed_origins,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    app.include_router(health_router, prefix="/api")
    app.include_router(auth_router, prefix="/api")
    app.include_router(items_router, prefix="/api")
    app.include_router(shopping_list_router, prefix="/api")

    return app


# Module-level instance for `uvicorn app.main:app` (see backend/Dockerfile).
app = create_app()

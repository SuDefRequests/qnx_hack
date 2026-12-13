"""AION host backend (FastAPI).

Run:  uvicorn app.main:app --host 127.0.0.1 --port 8000   (from qnx_hack/backend)
Docs: http://127.0.0.1:8000/docs
"""

from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .api import auth, compiler, debugger, experiments, faults, hardware, machine, runs, runtime, system, websocket, workspaces
from .config import Settings, get_settings
from .database.db import init_db
from .dependencies import build_container
from .errors import AionError
from .repositories import runs as run_repo
from .services.seed import seed_demo_runs


def create_app(settings: Settings = None) -> FastAPI:
    settings = settings or get_settings()
    logging.basicConfig(level=settings.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    log = logging.getLogger("aion")

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        settings.ensure_dirs()
        init_db(settings.db_path)
        from .repositories import users as user_repo

        user_repo.purge_expired()
        interrupted = run_repo.mark_interrupted()
        if interrupted:
            log.warning("%d run(s) were active when the backend stopped; marked FAILED (trace incomplete)", interrupted)
        container = build_container(settings)
        container.telemetry.bind_loop(asyncio.get_running_loop())
        container.machine.bootstrap()
        app.state.container = container
        if settings.seed_demo_runs:
            await asyncio.to_thread(seed_demo_runs, container.runs)
        log.info("AION backend ready; spec %s", container.machine.current_spec_hash())
        yield
        active = container.runs.active
        if active is not None and not active.done.is_set():
            active.stop_event.set()
            active.done.wait(timeout=5)
        if container.hardware.client is not None:
            container.hardware.emergency_stop()  # never leave the robot armed without an operator
            container.hardware.client.close("backend shutting down")

    app = FastAPI(
        title="AION Host Backend",
        version="1.0.0",
        description=(
            "Machine specification, compiler, QNX runtime orchestration, deterministic simulation, fault injection, "
            "trace recording, causal debugging, replay and counterfactual experiments. "
            "LIVE_QNX results come from the native guest; SIMULATED results are labelled as simulated."
        ),
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["Content-Type", "Authorization"],
    )

    @app.exception_handler(AionError)
    async def aion_error(_request: Request, exc: AionError):
        return JSONResponse(status_code=exc.status_code, content=exc.to_dict())

    @app.exception_handler(RequestValidationError)
    async def validation_error(_request: Request, exc: RequestValidationError):
        details = [{"loc": list(e.get("loc", [])), "message": e.get("msg"), "type": e.get("type")} for e in exc.errors()]
        return JSONResponse(status_code=422, content={"error": {"code": "validation_failed",
                                                                "message": "request validation failed", "details": details}})

    @app.exception_handler(Exception)
    async def unexpected(_request: Request, exc: Exception):
        log.exception("unhandled error")
        return JSONResponse(status_code=500, content={"error": {"code": "internal_error",
                                                                "message": f"{type(exc).__name__}: {exc}", "details": None}})

    app.include_router(system.router)
    app.include_router(auth.router)
    guard = [Depends(auth.require_user)] if settings.auth_require else []
    for r in (workspaces, machine, compiler, runtime, hardware, runs, faults, debugger, experiments):
        app.include_router(r.router, dependencies=guard)
    app.include_router(websocket.router)
    return app


app = create_app()

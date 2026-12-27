"""Web page and its small JSON API. Sessions run on the server, so closing the tab does not stop them."""

import asyncio
import json
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, StringConstraints
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .config import COUNCILS, DATABASE, ConfigError, Council, load_councils, load_settings, parse_council
from .engine import convene
from .llm import LLM
from .storage import Store

STATIC = Path(__file__).parent / "static"


class Live:
    """The events of a running session. Any number of tabs can read them from the start."""

    def __init__(self):
        self.events: list[dict] = []
        self.finished = False
        self.changed = asyncio.Event()
        self.task: asyncio.Task | None = None

    def wake(self) -> None:
        self.changed.set()
        self.changed = asyncio.Event()

    def add(self, event: dict) -> None:
        self.events.append(event)
        self.wake()

    def finish(self) -> None:
        self.finished = True
        self.wake()

    async def sse(self) -> AsyncIterator[str]:
        sent = 0
        while True:
            changed = self.changed
            while sent < len(self.events):
                yield f"data: {json.dumps(self.events[sent])}\n\n"
                sent += 1
            if self.finished and sent == len(self.events):
                return
            if changed.is_set():
                continue
            try:
                await asyncio.wait_for(changed.wait(), 15)
            except TimeoutError:
                yield ": still here\n\n"


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.store = Store(DATABASE)
    app.state.store.stop_abandoned()
    app.state.live = {}
    app.state.llm, app.state.setup_error = None, None
    try:
        app.state.llm = LLM(load_settings())
    except ConfigError as e:
        app.state.setup_error = str(e)
    yield
    tasks = [live.task for live in app.state.live.values()]
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    if app.state.llm:
        await app.state.llm.client.aclose()
    app.state.store.close()


app = FastAPI(title="Council", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def protect(request: Request, call_next):
    # There is no login, so refuse requests that another website makes through the user's browser.
    origin = request.headers.get("origin")
    if request.method != "GET" and origin and urlsplit(origin).netloc != request.headers.get("host"):
        return JSONResponse({"detail": "Requests from other sites are not allowed."}, 403)
    response = await call_next(request)
    response.headers["Content-Security-Policy"] = "default-src 'self'; frame-ancestors 'none'; base-uri 'none'"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "no-cache"
    return response


app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1"])


def describe(council: Council) -> dict:
    return {
        "slug": council.slug,
        "name": council.name,
        "about": council.about,
        "theme": council.theme.model_dump(),
        "members": [m.model_dump(include={"name", "goal", "emblem", "color"}) for m in council.members],
        "chair": council.chair.model_dump(include={"name", "emblem", "color"}),
        "rebuttals": council.rounds.rebuttals,
        "calls": council.calls,
    }


@app.get("/")
def page():
    return FileResponse(STATIC / "index.html")


@app.get("/api/councils")
def councils(request: Request):
    found, errors = load_councils(COUNCILS)
    return {
        "councils": [describe(c) for c in found.values()],
        "errors": errors,
        "setup_error": request.app.state.setup_error,
        "notice": os.environ.get("NOTICE") or None,
    }


class NewSession(BaseModel):
    council: str
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20_000)]


@app.post("/api/sessions", status_code=201)
async def start(new: NewSession, request: Request):
    state = request.app.state
    if state.llm is None:
        raise HTTPException(503, state.setup_error)
    council = load_councils(COUNCILS)[0].get(new.council)
    if council is None:
        raise HTTPException(404, f"There is no council {new.council!r}, or its file has an error.")
    live = Live()
    started: asyncio.Future[int] = asyncio.get_running_loop().create_future()

    async def work():
        session = None
        try:
            async for event in convene(state.store, council, new.question, state.llm):
                if event["type"] == "session":
                    session = event["id"]
                    state.live[session] = live
                    started.set_result(session)
                live.add(event)
        except Exception as e:
            if not started.done():
                started.set_exception(e)
                return
            live.add({"type": "done", "status": "failed", "error": repr(e)})
            raise
        finally:
            if live.events and live.events[-1]["type"] != "done":
                live.add({"type": "done", "status": "stopped", "error": None})
            live.finish()
            state.live.pop(session, None)

    live.task = asyncio.create_task(work())
    return {"id": await started}


@app.get("/api/sessions")
async def history(request: Request):
    return request.app.state.store.history(200)


@app.get("/api/sessions/{session}")
async def session(session: int, request: Request):
    saved = request.app.state.store.get(session)
    if saved is None:
        raise HTTPException(404, "There is no such session.")
    try:
        saved["council_info"] = describe(parse_council(saved.pop("council_yaml"), saved["council"]))
    except ConfigError:  # saved with a file format this version no longer reads
        saved["council_info"] = None
    saved["live"] = session in request.app.state.live
    return saved


@app.get("/api/sessions/{session}/events")
async def events(session: int, request: Request):
    live = request.app.state.live.get(session)
    if live is None:
        raise HTTPException(404, "This session is not running.")
    return StreamingResponse(live.sse(), media_type="text/event-stream")


@app.post("/api/sessions/{session}/stop", status_code=204)
async def stop(session: int, request: Request):
    if live := request.app.state.live.get(session):
        live.task.cancel()


app.mount("/static", StaticFiles(directory=STATIC), name="static")

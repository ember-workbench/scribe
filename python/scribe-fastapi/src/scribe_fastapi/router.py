"""The routes of docs/protocol.md on FastAPI, and the write wrapper as a dependency.

```python
scribe = Scribe(session_factory=SessionLocal, get_user=current_user)
scribe.mount(app, prefix="/scribe")
```
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from anyio import CapacityLimiter, from_thread, to_thread
from anyio.lowlevel import RunVar
from fastapi import APIRouter, BackgroundTasks, Depends, FastAPI, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.encoders import jsonable_encoder
from sqlalchemy.exc import DataError, ProgrammingError
from sqlalchemy.orm import Session

from ._core.commands import Registry, registry
from ._core.hooks import set_waiter
from ._core.log import OpenCommand, opened
from ._core.protocol import HEADER_SEQ, MEDIA_TYPE, ScribeError, Stale, invalid, read_headers
from ._core.search import SearchIndex
from ._core.service import Config, Jobs, Reply, Service
from ._core.tokens import TokenConfig
from .jobs import SessionJobs
from .store import SqlStore


def _wait(awaitable: Awaitable[Any]) -> Any:
    """Waits for an `async` policy hook. The hook runs on the event loop of the app, and the worker
    thread of the request waits for it.
    """

    async def settle() -> Any:
        return await awaitable

    return from_thread.run(settle)


_threads: RunVar[CapacityLimiter] = RunVar("scribe_threads")


async def _in_thread(function: Callable[..., Any], *args: Any) -> Any:
    """Runs a function that can ask a policy hook in a worker thread.

    These threads have a limit of their own, as large as that of the thread pool of the app. Else a
    hook that needs a thread of the pool can wait for ever, when each thread waits for a hook.
    """
    limiter = _threads.get(None)
    if limiter is None:
        limiter = CapacityLimiter(to_thread.current_default_thread_limiter().total_tokens)
        _threads.set(limiter)
    return await to_thread.run_sync(function, *args, limiter=limiter)


set_waiter(_wait)


def default_actor(user: Any) -> str:
    return str(getattr(user, "id", user))


def respond(status: int, body: Any, seq: int | None = None) -> Response:
    headers = {HEADER_SEQ: str(seq)} if seq is not None else None
    content = json.dumps(jsonable_encoder(body))
    return Response(content, status_code=status, media_type=MEDIA_TYPE, headers=headers)


def error_response(caught: ScribeError) -> Response:
    return respond(caught.status, {"errors": caught.errors})


@dataclass
class Write:
    """What the write dependency gives the endpoint: the session of the write, and the open
    command (None when the request has no `X-Command` header).
    """

    session: Session
    command: OpenCommand | None


class Retry(Exception):
    """A retry of a host write. The answer has the seq of the first write (ADR 0070)."""

    def __init__(self, seq: int):
        self.seq = seq


async def _body(request: Request) -> Any:
    try:
        return json.loads(await request.body() or b"null")
    except ValueError:
        return None


def _execute(session: Session) -> Callable[[str, dict[str, Any]], list[dict[str, Any]]]:
    """Runs one search statement with the driver (psycopg): the SQL has `%(name)s` parameters."""

    def execute(sql: str, params: dict[str, Any]) -> list[dict[str, Any]]:
        try:
            result = session.connection().exec_driver_sql(sql, params)
        except (DataError, ProgrammingError) as caught:
            # A value that the column cannot have, for example a text for an integer.
            raise invalid("The search failed", detail=str(caught.orig)) from caught
        return [dict(row) for row in result.mappings()]

    return execute


class Scribe:
    """The command server of one host.

    `get_user` is a FastAPI dependency that gives the current user. `actor(user)` gives the id
    of the user in the log. `jobs` is a job backend; the default runs each job in a background
    task of FastAPI. `search` has the indexes of `POST /search-results`, on the Postgres
    database of `session_factory`. `reads_all_history(user, scope)` is `True` when the user may
    read the log rows of all users in the scope; without it, a user reads only the own log rows
    (ADR 0019).
    """

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def __init__(
        self,
        *,
        session_factory: Callable[[], Session],
        get_user: Callable[..., Any],
        actor: Callable[[Any], str] = default_actor,
        registry: Registry = registry,
        tokens: TokenConfig | None = None,
        jobs: Jobs | None = None,
        search: dict[str, SearchIndex] | None = None,
        reads_all_history: Callable[[Any, str], bool] | None = None,
    ):
        self.session_factory = session_factory
        self.config = Config(
            registry=registry,
            actor=actor,
            tokens=tokens,
            jobs=jobs or SessionJobs(session_factory, registry),
            search=search or {},
            reads_all_history=reads_all_history,
        )
        self.router = self._router(get_user)
        self.write = Depends(self._write_dependency(get_user), scope="function")

    def mount(self, app: FastAPI, prefix: str = "/scribe") -> None:
        """Adds the routes, and the error handlers of host writes, to the app."""
        app.include_router(self.router, prefix=prefix)
        app.add_exception_handler(ScribeError, self._scribe_error)
        app.add_exception_handler(Stale, self._stale)
        app.add_exception_handler(Retry, self._retry)

    def _call(self, handler: Callable[[Service], Reply]) -> Reply | ScribeError:
        with self.session_factory() as session:
            try:
                return handler(Service(self.config, SqlStore(session), session))
            except ScribeError as caught:
                return caught

    async def _reply(
        self, handler: Callable[[Service], Reply], tasks: BackgroundTasks | None = None
    ) -> Response:
        reply = await _in_thread(self._call, handler)
        if isinstance(reply, ScribeError):
            return error_response(reply)
        if reply.job and tasks is not None and self.config.jobs:
            tasks.add_task(self.config.jobs.enqueue, reply.job)
        return respond(reply.status, reply.body, reply.seq)

    def _router(self, get_user: Callable[..., Any]) -> APIRouter:
        router = APIRouter()
        user_dependency = Depends(get_user)

        @router.get("/commands")
        async def commands(request: Request, user: Any = user_dependency) -> Response:
            context = request.query_params.get("filter[context]")
            return await self._reply(lambda s: s.catalog(user, context))

        @router.get("/commands/{id}/options")
        async def options(request: Request, id: str, user: Any = user_dependency) -> Response:
            params = request.query_params.get
            return await self._reply(lambda s: s.options(user, id, request.url.path, params))

        @router.post("/command-runs")
        async def command_runs(
            request: Request, tasks: BackgroundTasks, user: Any = user_dependency
        ) -> Response:
            body = await _body(request)
            return await self._reply(lambda s: s.run(user, body, request.headers.get), tasks)

        @router.get("/command-runs/{id}")
        async def command_run(id: str, user: Any = user_dependency) -> Response:
            return await self._reply(lambda s: s.poll(user, id))

        @router.get("/history-entries")
        async def history_entries(request: Request, user: Any = user_dependency) -> Response:
            params = request.query_params.get
            return await self._reply(lambda s: s.history(user, request.url.path, params))

        @router.post("/undos")
        async def undos(request: Request, user: Any = user_dependency) -> Response:
            body = await _body(request)
            return await self._reply(lambda s: s.undo_or_redo(user, body, undo=True))

        @router.post("/redos")
        async def redos(request: Request, user: Any = user_dependency) -> Response:
            body = await _body(request)
            return await self._reply(lambda s: s.undo_or_redo(user, body, undo=False))

        @router.post("/search-results")
        async def search_results(request: Request, user: Any = user_dependency) -> Response:
            body = await _body(request)
            return await self._reply(lambda s: s.search(user, body, _execute(s.session)))

        @router.post("/search-tokens")
        async def search_tokens(request: Request, user: Any = user_dependency) -> Response:
            body = await _body(request)
            return await self._reply(lambda s: s.token(user, body))

        return router

    def _open_command(
        self, request: Request, headers: Any, user: Any, store: SqlStore
    ) -> OpenCommand | None:
        if headers.command is None or request.method in ("GET", "HEAD"):
            return None
        return OpenCommand(
            store,
            command=headers.command.id,
            scope=headers.command.scope or "",
            actor=self.config.actor(user),
            group=headers.group,
            client_id=headers.client_id,
            if_match=headers.if_match,
        )

    def _write_dependency(
        self, get_user: Callable[..., Any]
    ) -> Callable[..., AsyncIterator[Write]]:
        async def write(
            request: Request, response: Response, user: Any = Depends(get_user)
        ) -> AsyncIterator[Write]:
            """The write wrapper (ADR 0010). It runs the endpoint in one transaction: it
            commits when the endpoint returns, and rolls back when it raises.
            """
            headers = read_headers(request.headers.get)
            if headers.errors:
                raise ScribeError(400, headers.errors)
            session = self.session_factory()
            # For `_stale`: an exception handler has no dependencies.
            request.state.scribe_user = user

            def on_append(seq: int) -> None:
                response.headers[HEADER_SEQ] = str(seq)

            store = SqlStore(session, on_append)
            try:
                command = self._open_command(request, headers, user, store)
                if command is not None and headers.client_id:
                    seq = await run_in_threadpool(
                        store.logged_retry, command.actor, headers.client_id
                    )
                    if seq is not None:
                        raise Retry(seq)
                if command is None:
                    yield Write(session, None)
                else:
                    with opened(command):
                        yield Write(session, command)
                await run_in_threadpool(session.commit)
            except BaseException:
                await run_in_threadpool(session.rollback)
                raise
            finally:
                await run_in_threadpool(session.close)

        return write

    async def _scribe_error(self, request: Request, caught: Exception) -> Response:
        assert isinstance(caught, ScribeError)
        return error_response(caught)

    async def _stale(self, request: Request, caught: Exception) -> Response:
        assert isinstance(caught, Stale)

        def build() -> ScribeError:
            with self.session_factory() as session:
                service = Service(self.config, SqlStore(session))
                user = getattr(request.state, "scribe_user", None)
                return service.stale(user, caught.model, caught.object_id, caught.version)

        return error_response(await _in_thread(build))

    async def _retry(self, request: Request, caught: Exception) -> Response:
        assert isinstance(caught, Retry)
        return respond(200, {"meta": {"seq": caught.seq, "retry": True}}, caught.seq)

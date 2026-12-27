"""The routes of docs/protocol.md. Mount them with `path("scribe/", include("scribe_django.urls"))`.

The views keep the CSRF check of Django. A browser client sends the CSRF token.
"""

from __future__ import annotations

from collections.abc import Callable
from functools import wraps
from typing import Any

from django.db import DataError, ProgrammingError, connection, transaction
from django.http import HttpRequest, HttpResponse
from django.views.decorators.http import require_GET, require_POST

from ._core.protocol import ScribeError, invalid
from ._core.service import Reply, Service
from .conf import config
from .http import body, error_response, respond
from .store import DjangoStore


def _route(handler: Callable[..., Reply]) -> Callable[..., HttpResponse]:
    @wraps(handler)
    def view(request: HttpRequest, *args: Any, **kwargs: Any) -> HttpResponse:
        settings = config()
        service = Service(settings, DjangoStore())
        try:
            reply = handler(service, request, *args, **kwargs)
        except ScribeError as caught:
            return error_response(caught)
        if reply.job and settings.jobs:
            jobs, job = settings.jobs, reply.job
            transaction.on_commit(lambda: jobs.enqueue(job))
        return respond(reply.status, reply.body, reply.seq)

    return view


def _user(request: HttpRequest) -> Any:
    return getattr(request, "user", None)


@require_GET
@_route
def commands(service: Service, request: HttpRequest) -> Reply:
    return service.catalog(_user(request), request.GET.get("filter[context]"))


@require_GET
@_route
def options(service: Service, request: HttpRequest, id: str) -> Reply:
    return service.options(_user(request), id, request.path, request.GET.get)


@require_POST
@_route
def command_runs(service: Service, request: HttpRequest) -> Reply:
    return service.run(_user(request), body(request), lambda name: request.headers.get(name))


@require_GET
@_route
def command_run(service: Service, request: HttpRequest, id: str) -> Reply:
    return service.poll(_user(request), id)


@require_GET
@_route
def history_entries(service: Service, request: HttpRequest) -> Reply:
    return service.history(_user(request), request.path, request.GET.get)


@require_POST
@_route
def undos(service: Service, request: HttpRequest) -> Reply:
    return service.undo_or_redo(_user(request), body(request), undo=True)


@require_POST
@_route
def redos(service: Service, request: HttpRequest) -> Reply:
    return service.undo_or_redo(_user(request), body(request), undo=False)


@require_POST
@_route
def search_tokens(service: Service, request: HttpRequest) -> Reply:
    return service.token(_user(request), body(request))


def execute(sql: str, params: dict[str, Any]) -> list[dict[str, Any]]:
    """Runs one search statement on the default database (Postgres)."""
    with connection.cursor() as cursor:
        try:
            cursor.execute(sql, params)
        except (DataError, ProgrammingError) as caught:
            # A value that the column cannot have, for example a text for an integer.
            raise invalid("The search failed", detail=str(caught)) from caught
        columns = [column.name for column in cursor.description]
        return [dict(zip(columns, row, strict=True)) for row in cursor.fetchall()]


@require_POST
@_route
def search_results(service: Service, request: HttpRequest) -> Reply:
    return service.search(_user(request), body(request), execute)

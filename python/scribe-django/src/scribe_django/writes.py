"""How host writes reach the log (ADR 0010): `record()` and the write wrapper.

The wrapper reads the headers of ADR 0009, opens a command and runs the write in one
transaction. The host code calls `record(instance, before, after)` next to each write. With no
open command (a job, a console task), `record()` does nothing.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from functools import wraps
from typing import Any

from django.core.serializers.json import DjangoJSONEncoder
from django.db import models
from django.http import HttpRequest, HttpResponse

from ._core.log import Change, OpenCommand, current_command, diff, opened, record_change
from ._core.protocol import HEADER_SEQ, ScribeError, Stale, read_headers
from ._core.service import Service
from .conf import config
from .http import error_response, respond
from .store import DjangoStore

SAFE_METHODS = ("GET", "HEAD", "OPTIONS")


def snapshot(instance: models.Model) -> dict[str, Any]:
    """The fields of a model instance, as JSON values, for `record()`."""
    values = {f.attname: f.value_from_object(instance) for f in instance._meta.concrete_fields}
    result: dict[str, Any] = json.loads(json.dumps(values, cls=DjangoJSONEncoder))
    return result


def _op(before: dict[str, Any] | None, after: dict[str, Any] | None) -> str:
    if before is None:
        return "create"
    return "delete" if after is None else "update"


def record(
    instance: models.Model, before: dict[str, Any] | None, after: dict[str, Any] | None
) -> None:
    """Logs one write of `instance`. `before` is None for a create, `after` is None for a delete.

    Each value is a `snapshot()`, with the `version` field of the model.
    """
    if current_command() is None:
        return
    pk = instance._meta.pk
    assert pk is not None
    object_id = instance.pk if instance.pk is not None else (before or after or {})[pk.attname]
    op = _op(before, after)
    changed_before, changed_after = diff(before, after)
    record_change(
        Change(
            model=instance._meta.model_name or "",
            label=instance._meta.label,
            object_id=str(object_id),
            op=op,
            before=changed_before,
            after=changed_after,
            version_before=before.get("version") if before else None,
            version_after=after.get("version") if after else None,
        )
    )


def check_version(instance: models.Model) -> None:
    """Raises `Stale` (409) when `If-Match` of the open command names another version."""
    command = current_command()
    version = getattr(instance, "version", None)
    if command is not None and command.if_match is not None and version != command.if_match:
        raise Stale(instance._meta.label, str(instance.pk), version)


class _Rollback(Exception):
    def __init__(self, response: HttpResponse):
        self.response = response


class _Retry(Exception):
    def __init__(self, seq: int):
        self.seq = seq


def _retry_response(seq: int) -> HttpResponse:
    # A retry applies nothing. Its answer has the seq of the first write (ADR 0070).
    return respond(200, {"meta": {"seq": seq, "retry": True}}, seq)


def _logged(
    request: HttpRequest,
    call: Callable[[], HttpResponse],
    actor: Callable[[], str] | None,
) -> HttpResponse:
    """Runs `call` in a transaction with an open command. With `actor` None, the caller sets
    the user and the actor of the command (and checks the retry) after its own authentication.
    """
    headers = read_headers(lambda name: request.headers.get(name))
    if headers.errors:
        return error_response(ScribeError(400, headers.errors))
    if headers.command is None or request.method in SAFE_METHODS:
        return call()
    store = DjangoStore()
    command = OpenCommand(
        store,
        command=headers.command.id,
        scope=headers.command.scope or "",
        actor="",
        group=headers.group,
        client_id=headers.client_id,
        if_match=headers.if_match,
        user=getattr(request, "user", None) if actor else None,
    )
    try:
        response = _run_open(store, command, call, actor)
    except (_Rollback, _Retry, Stale, ScribeError) as caught:
        return _refusal(store, command.user, caught)
    if command.seq is not None:
        response[HEADER_SEQ] = str(command.seq)
    return response


def _refusal(store: DjangoStore, user: Any, caught: Exception) -> HttpResponse:
    """The answer of a write that was rolled back, or that did not run."""
    if isinstance(caught, _Rollback):
        return caught.response
    if isinstance(caught, _Retry):
        return _retry_response(caught.seq)
    if isinstance(caught, Stale):
        service = Service(config(), store)
        caught = service.stale(user, caught.model, caught.object_id, caught.version)
    assert isinstance(caught, ScribeError)
    return error_response(caught)


def _run_open(
    store: DjangoStore,
    command: OpenCommand,
    call: Callable[[], HttpResponse],
    actor: Callable[[], str] | None,
) -> HttpResponse:
    if actor is not None:
        command.actor = actor()
        check_retry(command)
    with store.atomic(), opened(command):
        response = call()
        if response.status_code >= 400:
            raise _Rollback(response)
    return response


def check_retry(command: OpenCommand) -> None:
    if command.client_id:
        seq = command.store.logged_retry(command.actor, command.client_id)
        if seq is not None:
            raise _Retry(seq)


def logged_write(view: Callable[..., HttpResponse]) -> Callable[..., HttpResponse]:
    """A view decorator: the write wrapper of ADR 0010 for a plain Django view."""

    @wraps(view)
    def wrapper(request: HttpRequest, *args: Any, **kwargs: Any) -> HttpResponse:
        user = getattr(request, "user", None)
        return _logged(
            request, lambda: view(request, *args, **kwargs), lambda: config().actor(user)
        )

    return wrapper


class CommandWriteMixin:
    """The write wrapper for a Django REST framework view or viewset.

    The command opens before the view runs. Its actor comes from `request.user` after the
    authentication of DRF.
    """

    def dispatch(self, request: HttpRequest, *args: Any, **kwargs: Any) -> HttpResponse:
        parent: Callable[..., HttpResponse] = getattr(super(), "dispatch")
        return _logged(request, lambda: parent(request, *args, **kwargs), None)

    def initial(self, request: Any, *args: Any, **kwargs: Any) -> None:
        getattr(super(), "initial")(request, *args, **kwargs)
        command = current_command()
        if command is not None:
            command.user = request.user
            command.actor = config().actor(request.user)
            check_retry(command)

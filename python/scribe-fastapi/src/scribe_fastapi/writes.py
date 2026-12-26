"""How host writes reach the log (ADR 0010): `record()`, `snapshot()` and `check_version()`.

The host code calls `record(instance, before, after)` next to each write. With no open command
(a job, a console task), `record()` does nothing. Scribe does not use ORM events, because bulk
updates skip them.
"""

from __future__ import annotations

from typing import Any

from fastapi.encoders import jsonable_encoder

from ._core.log import Change, current_command, diff, record_change
from ._core.protocol import Stale
from .store import label_of


def snapshot(instance: Any) -> dict[str, Any]:
    """The column values of a mapped object, as JSON values, for `record()`."""
    columns = type(instance).__mapper__.column_attrs
    values = {column.key: getattr(instance, column.key) for column in columns}
    result: dict[str, Any] = jsonable_encoder(values)
    return result


def _object_id(instance: Any, values: dict[str, Any]) -> str:
    mapper = type(instance).__mapper__
    key = mapper.get_property_by_column(mapper.primary_key[0]).key
    return str(values.get(key, getattr(instance, key)))


def _op(before: dict[str, Any] | None, after: dict[str, Any] | None) -> str:
    if before is None:
        return "create"
    return "delete" if after is None else "update"


def record(instance: Any, before: dict[str, Any] | None, after: dict[str, Any] | None) -> None:
    """Logs one write of `instance`. `before` is None for a create, `after` is None for a delete.

    Each value is a `snapshot()`, with the `version` column of the model. Call it after a
    flush, so a new row has its id.
    """
    if current_command() is None:
        return
    op = _op(before, after)
    changed_before, changed_after = diff(before, after)
    record_change(
        Change(
            model=type(instance).__name__.lower(),
            label=label_of(type(instance)),
            object_id=_object_id(instance, after or before or {}),
            op=op,
            before=changed_before,
            after=changed_after,
            version_before=before.get("version") if before else None,
            version_after=after.get("version") if after else None,
        )
    )


def check_version(instance: Any) -> None:
    """Raises `Stale` (409) when `If-Match` of the open command names another version."""
    command = current_command()
    version = getattr(instance, "version", None)
    if command is not None and command.if_match is not None and version != command.if_match:
        raise Stale(label_of(type(instance)), _object_id(instance, {}), version)

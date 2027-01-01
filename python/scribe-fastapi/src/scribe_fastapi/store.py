"""The storage of the log on SQLAlchemy, and the reverters of the host models."""

from __future__ import annotations

import importlib
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import date, datetime
from typing import Any, Protocol

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, selectinload

from ._core.log import Change, LoggedCommand, Run, group_key
from .models import CommandChange, CommandLog, CommandRun


def label_of(cls: type) -> str:
    """The label of a mapped class in the log: `module:QualifiedName`."""
    return f"{cls.__module__}:{cls.__qualname__}"


def _class(label: str) -> Any:
    module, _, name = label.partition(":")
    found: Any = importlib.import_module(module)
    for part in name.split("."):
        found = getattr(found, part)
    return found


class Reverter(Protocol):
    """Undoes and applies again the changes of one model. Each method gives the new version."""

    def version(self, session: Session, object_id: str) -> int | None: ...

    def revert(self, session: Session, change: Change) -> int | None: ...

    def reapply(self, session: Session, change: Change) -> int | None: ...


class ModelReverter:
    """The default reverter. It writes the mapped object through the session, and sets
    `version` itself.
    """

    def __init__(self, model: Any):
        self.model = model
        self.columns = {column.key: column for column in model.__mapper__.column_attrs}

    def _pk(self, object_id: str) -> Any:
        column = self.model.__mapper__.primary_key[0]
        return column.type.python_type(object_id)

    def version(self, session: Session, object_id: str) -> int | None:
        found = session.get(self.model, self._pk(object_id), populate_existing=True)
        return None if found is None else found.version

    def revert(self, session: Session, change: Change) -> int | None:
        if change.op == "create":
            return self._delete(session, change.object_id)
        if change.op == "delete":
            return self._write(
                session, change.object_id, change.before or {}, change.version_before
            )
        current = self.version(session, change.object_id)
        return self._write(session, change.object_id, change.before or {}, current)

    def reapply(self, session: Session, change: Change) -> int | None:
        if change.op == "delete":
            return self._delete(session, change.object_id)
        current = self.version(session, change.object_id)
        return self._write(session, change.object_id, change.after or {}, current)

    def _delete(self, session: Session, object_id: str) -> None:
        found = session.get(self.model, self._pk(object_id))
        if found is not None:
            session.delete(found)
            session.flush()

    def _value(self, name: str, value: Any) -> Any:
        kind = self.columns[name].columns[0].type.python_type
        if isinstance(value, str) and kind in (date, datetime):
            return kind.fromisoformat(value)
        return value

    def _write(
        self, session: Session, object_id: str, values: dict[str, Any], version: int | None
    ) -> int:
        found = session.get(self.model, self._pk(object_id))
        if found is None:
            found = self.model()
            session.add(found)
        for name, value in values.items():
            if name in self.columns and name != "version":
                setattr(found, name, self._value(name, value))
        found.version = (version or 0) + 1
        session.flush()
        return int(found.version)


_reverters: dict[str, Reverter] = {}


def register_reverter(model: type, reverter: Reverter) -> None:
    """Replaces the default reverter of a mapped class."""
    _reverters[label_of(model)] = reverter


def reverter_for(label: str) -> Reverter:
    return _reverters.get(label) or ModelReverter(_class(label))


def _change(row: CommandChange) -> Change:
    return Change(
        model=row.model,
        label=row.label,
        object_id=row.object_id,
        op=row.op,
        before=row.before,
        after=row.after,
        version_before=row.version_before,
        version_after=row.version_after,
        undo_version=row.undo_version,
        key=row.id,
    )


def _logged(log: CommandLog) -> LoggedCommand:
    return LoggedCommand(
        seq=log.seq,
        command=log.command,
        scope=log.scope,
        group=log.group,
        actor=log.actor,
        created_at=log.created_at,
        undone=log.undone,
        client_id=log.client_id,
        changes=[_change(row) for row in log.changes],
    )


def _run(row: CommandRun) -> Run:
    return Run(
        id=row.id,
        command=row.command,
        arguments=row.arguments,
        context=row.context,
        actor=row.actor,
        client_id=row.client_id,
        status=row.status,
        progress=row.progress,
        result=row.result,
        seq=row.seq,
        error=row.error,
    )


class SqlStore:
    """The `Store` of the core on one SQLAlchemy session.

    `on_append(seq)` runs when the first change of a command writes the log row.
    """

    def __init__(self, session: Session, on_append: Callable[[int], None] | None = None):
        self.session = session
        self.on_append = on_append

    @contextmanager
    def atomic(self) -> Iterator[None]:
        try:
            yield
            self.session.commit()
        except BaseException:
            self.session.rollback()
            raise

    def append_log(
        self, *, scope: str, command: str, actor: str, group: str | None, client_id: str | None
    ) -> tuple[CommandLog, int]:
        # The unique (scope, seq) constraint refuses a second write with the same seq.
        top = self.session.scalar(select(func.max(CommandLog.seq)).where(CommandLog.scope == scope))
        seq = (top or 0) + 1
        log = CommandLog(
            seq=seq,
            scope=scope,
            command=command,
            actor=actor,
            client_id=client_id,
            group=group,
            group_key=group_key(scope, seq, group),
        )
        self.session.add(log)
        self.session.flush()
        if self.on_append:
            self.on_append(seq)
        return log, seq

    def add_change(self, log: CommandLog, change: Change) -> None:
        self.session.add(
            CommandChange(
                log_id=log.id,
                model=change.model,
                label=change.label,
                object_id=change.object_id,
                op=change.op,
                before=change.before,
                after=change.after,
                version_before=change.version_before,
                version_after=change.version_after,
            )
        )
        self.session.flush()

    def logged_retry(self, actor: str, client_id: str) -> int | None:
        query = select(CommandLog.seq).where(
            CommandLog.actor == actor, CommandLog.client_id == client_id
        )
        return self.session.scalar(query.order_by(CommandLog.id).limit(1))

    def last_write(self, label: str, object_id: str) -> tuple[str, int, str] | None:
        query = (
            select(CommandLog.actor, CommandLog.seq, CommandLog.scope)
            .join(CommandChange, CommandChange.log_id == CommandLog.id)
            .where(CommandChange.label == label, CommandChange.object_id == object_id)
            .order_by(CommandChange.id.desc())
            .limit(1)
        )
        row = self.session.execute(query).first()
        return (row[0], row[1], row[2]) if row else None

    def history_keys(
        self, scope: str, start: int, count: int, actor: str | None = None
    ) -> list[str]:
        top = func.max(CommandLog.seq)
        query = (
            select(CommandLog.group_key)
            .where(CommandLog.scope == scope)
            .group_by(CommandLog.group_key)
            .order_by(top.desc())
            .offset(start)
            .limit(count)
        )
        if actor is not None:
            query = query.where(CommandLog.actor == actor)
        return list(self.session.scalars(query))

    def group(self, key: str) -> list[LoggedCommand]:
        return self.groups([key]).get(key, [])

    def groups(self, keys: list[str]) -> dict[str, list[LoggedCommand]]:
        query = (
            select(CommandLog)
            .where(CommandLog.group_key.in_(keys))
            .order_by(CommandLog.id)
            .options(selectinload(CommandLog.changes))
            .execution_options(populate_existing=True)
        )
        found: dict[str, list[LoggedCommand]] = {}
        for log in self.session.scalars(query):
            found.setdefault(log.group_key, []).append(_logged(log))
        return found

    def save_group(self, key: str, undone: bool, changes: list[Change]) -> None:
        self.session.execute(
            update(CommandLog).where(CommandLog.group_key == key).values(undone=undone)
        )
        for change in changes:
            self.session.execute(
                update(CommandChange)
                .where(CommandChange.id == change.key)
                .values(undo_version=change.undo_version)
            )

    def current_version(self, label: str, object_id: str) -> int | None:
        return reverter_for(label).version(self.session, object_id)

    def revert(self, change: Change) -> int | None:
        return reverter_for(change.label).revert(self.session, change)

    def reapply(self, change: Change) -> int | None:
        return reverter_for(change.label).reapply(self.session, change)

    def find_run(self, id: str) -> Run | None:
        row = self.session.get(CommandRun, id, populate_existing=True)
        return _run(row) if row else None

    def find_retry(self, actor: str, client_id: str) -> Run | None:
        query = select(CommandRun).where(
            CommandRun.actor == actor, CommandRun.client_id == client_id
        )
        row = self.session.scalars(query.limit(1)).first()
        return _run(row) if row else None

    def save_run(self, run: Run) -> None:
        self.session.merge(
            CommandRun(
                id=run.id,
                command=run.command,
                arguments=run.arguments,
                context=run.context,
                actor=run.actor,
                client_id=run.client_id,
                status=run.status,
                progress=run.progress,
                result=run.result,
                seq=run.seq,
                error=run.error,
            )
        )
        self.session.flush()

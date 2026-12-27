"""The storage of the log on the Django ORM, and the reverters of the host models."""

from __future__ import annotations

from typing import Any, Protocol

from django.apps import apps
from django.db import models, transaction
from django.db.models import Max

from ._core.log import Change, LoggedCommand, Run, group_key
from .models import CommandChange, CommandLog, CommandRun


class Reverter(Protocol):
    """Undoes and applies again the changes of one model. Each method gives the new version."""

    def version(self, object_id: str) -> int | None: ...

    def revert(self, change: Change) -> int | None: ...

    def reapply(self, change: Change) -> int | None: ...


class ModelReverter:
    """The default reverter. It writes through `save()` and `delete()` of the model.

    It sets `version` itself, so the `save()` of the model must not change `version`.
    """

    def __init__(self, model: type[models.Model]):
        self.model = model

    def version(self, object_id: str) -> int | None:
        found = self.model._default_manager.filter(pk=object_id).values_list("version").first()
        return found[0] if found else None

    def revert(self, change: Change) -> int | None:
        if change.op == "create":
            return self._delete(change.object_id)
        if change.op == "delete":
            return self._write(change.object_id, change.before or {}, change.version_before or 0)
        return self._write(change.object_id, change.before or {}, self.version(change.object_id))

    def reapply(self, change: Change) -> int | None:
        if change.op == "delete":
            return self._delete(change.object_id)
        return self._write(change.object_id, change.after or {}, self.version(change.object_id))

    def _delete(self, object_id: str) -> None:
        for instance in self.model._default_manager.filter(pk=object_id):
            instance.delete()

    def _write(self, object_id: str, values: dict[str, Any], version: int | None) -> int:
        instance = self.model._default_manager.filter(pk=object_id).first()
        if instance is None:
            instance = self.model(pk=object_id)
        fields = {field.attname: field for field in self.model._meta.concrete_fields}
        for name, value in values.items():
            if name in fields and name != "version":
                setattr(instance, name, fields[name].to_python(value))
        next_version = (version or 0) + 1
        setattr(instance, "version", next_version)
        instance.save()
        return next_version


_reverters: dict[str, Reverter] = {}


def register_reverter(model: type[models.Model] | str, reverter: Reverter) -> None:
    """Replaces the default reverter of a model (`app_label.Model` or the class)."""
    label = model if isinstance(model, str) else model._meta.label
    _reverters[label] = reverter


def reverter_for(label: str) -> Reverter:
    return _reverters.get(label) or ModelReverter(apps.get_model(label))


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
        key=row.pk,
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
        changes=[_change(row) for row in sorted(log.changes.all(), key=lambda r: r.pk)],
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


class DjangoStore:
    """The `Store` of the core on the default database."""

    def atomic(self) -> transaction.Atomic:
        return transaction.atomic()

    def append_log(
        self, *, scope: str, command: str, actor: str, group: str | None, client_id: str | None
    ) -> tuple[CommandLog, int]:
        # The unique (scope, seq) constraint refuses a second write with the same seq.
        top = CommandLog.objects.filter(scope=scope).aggregate(top=Max("seq"))["top"] or 0
        seq = top + 1
        log = CommandLog.objects.create(
            seq=seq,
            scope=scope,
            command=command,
            actor=actor,
            client_id=client_id,
            group=group,
            group_key=group_key(scope, seq, group),
        )
        return log, seq

    def add_change(self, log: CommandLog, change: Change) -> None:
        CommandChange.objects.create(
            log=log,
            model=change.model,
            label=change.label,
            object_id=change.object_id,
            op=change.op,
            before=change.before,
            after=change.after,
            version_before=change.version_before,
            version_after=change.version_after,
        )

    def logged_retry(self, actor: str, client_id: str) -> int | None:
        found = CommandLog.objects.filter(actor=actor, client_id=client_id).values_list("seq")
        first = found.order_by("id").first()
        return first[0] if first else None

    def last_write(self, label: str, object_id: str) -> tuple[str, int, str] | None:
        row = (
            CommandChange.objects.filter(label=label, object_id=object_id)
            .select_related("log")
            .order_by("-id")
            .first()
        )
        return (row.log.actor, row.log.seq, row.log.scope) if row else None

    def history_keys(
        self, scope: str, start: int, count: int, actor: str | None = None
    ) -> list[str]:
        logs = CommandLog.objects.filter(scope=scope)
        if actor is not None:
            logs = logs.filter(actor=actor)
        rows = (
            logs.values("group_key")
            .annotate(top=Max("seq"))
            .order_by("-top")[start : start + count]
        )
        return [row["group_key"] for row in rows]

    def group(self, key: str) -> list[LoggedCommand]:
        return self.groups([key]).get(key, [])

    def groups(self, keys: list[str]) -> dict[str, list[LoggedCommand]]:
        logs = CommandLog.objects.filter(group_key__in=keys)
        found: dict[str, list[LoggedCommand]] = {}
        for log in logs.order_by("id").prefetch_related("changes"):
            found.setdefault(log.group_key, []).append(_logged(log))
        return found

    def save_group(self, key: str, undone: bool, changes: list[Change]) -> None:
        CommandLog.objects.filter(group_key=key).update(undone=undone)
        for change in changes:
            CommandChange.objects.filter(pk=change.key).update(undo_version=change.undo_version)

    def current_version(self, label: str, object_id: str) -> int | None:
        return reverter_for(label).version(object_id)

    def revert(self, change: Change) -> int | None:
        return reverter_for(change.label).revert(change)

    def reapply(self, change: Change) -> int | None:
        return reverter_for(change.label).reapply(change)

    def find_run(self, id: str) -> Run | None:
        row = CommandRun.objects.filter(pk=id).first()
        return _run(row) if row else None

    def find_retry(self, actor: str, client_id: str) -> Run | None:
        row = CommandRun.objects.filter(actor=actor, client_id=client_id).first()
        return _run(row) if row else None

    def save_run(self, run: Run) -> None:
        CommandRun.objects.update_or_create(
            pk=run.id,
            defaults={
                "command": run.command,
                "arguments": run.arguments,
                "context": run.context,
                "actor": run.actor,
                "client_id": run.client_id,
                "status": run.status,
                "progress": run.progress,
                "result": run.result,
                "seq": run.seq,
                "error": run.error,
            },
        )

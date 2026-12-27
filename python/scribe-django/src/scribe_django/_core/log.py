"""The command log (ADR 0010): the rows, the storage interface and the open command."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager
from contextvars import ContextVar
from dataclasses import KW_ONLY, dataclass, field
from datetime import datetime
from typing import Any, Protocol


@dataclass
class Change:
    """One change row. `model` is the name in the protocol (`note`). `label` finds the model.

    `undo_version` is the version that the last undo wrote, for the check of a redo.
    `key` is the id of the row in the store.
    """

    model: str
    label: str
    object_id: str
    op: str
    before: dict[str, Any] | None
    after: dict[str, Any] | None
    version_before: int | None
    version_after: int | None
    undo_version: int | None = None
    key: Any = None

    def resource(self) -> dict[str, Any]:
        return {
            "model": self.model,
            "objectId": self.object_id,
            "op": self.op,
            "before": self.before,
            "after": self.after,
            "versionBefore": self.version_before,
            "versionAfter": self.version_after,
        }


@dataclass
class LoggedCommand:
    """One log row and its changes."""

    seq: int
    command: str
    scope: str
    group: str | None
    actor: str
    created_at: datetime
    undone: bool
    changes: list[Change] = field(default_factory=list)
    client_id: str | None = None


@dataclass
class Run:
    """One run of a command (a `command-runs` resource)."""

    id: str
    command: str
    arguments: dict[str, Any]
    context: dict[str, str]
    actor: str
    client_id: str | None = None
    status: str = "done"
    progress: float | None = None
    result: Any = None
    seq: int | None = None
    error: dict[str, Any] | None = None

    def resource(self) -> dict[str, Any]:
        return {
            "type": "command-runs",
            "id": self.id,
            "attributes": {
                "command": self.command,
                "arguments": self.arguments,
                "context": self.context,
                "status": self.status,
                "progress": self.progress,
                "result": self.result,
                "seq": self.seq,
                "error": self.error,
            },
        }


def group_key(scope: str, seq: int, group: str | None) -> str:
    """The id of a history entry: the group, or the scope and seq of a write with no group."""
    return group or f"{scope}/{seq}"


class Store(Protocol):
    """The storage of one stack: the log tables, the runs and the reverters of the host."""

    def atomic(self) -> AbstractContextManager[Any]: ...

    def append_log(
        self, *, scope: str, command: str, actor: str, group: str | None, client_id: str | None
    ) -> tuple[Any, int]:
        """Writes a log row with the next seq of the scope. Gives the row and its seq."""
        ...

    def add_change(self, log: Any, change: Change) -> None: ...

    def logged_retry(self, actor: str, client_id: str) -> int | None:
        """The seq of a logged write of the user with this client id, or None."""
        ...

    def last_write(self, label: str, object_id: str) -> tuple[str, int, str] | None:
        """The actor, seq and scope of the last logged write of a record."""
        ...

    def history_keys(
        self, scope: str, start: int, count: int, actor: str | None = None
    ) -> list[str]:
        """The keys of the history entries of a scope, newest first. With `actor`, only the log
        rows of that user count, for the pages and for the order.
        """
        ...

    def group(self, key: str) -> list[LoggedCommand]:
        """The log rows of one history entry, oldest first, with their changes in order."""
        ...

    def groups(self, keys: list[str]) -> dict[str, list[LoggedCommand]]:
        """The log rows of more than one history entry, by key, as `group` gives them."""
        ...

    def save_group(self, key: str, undone: bool, changes: list[Change]) -> None: ...

    def current_version(self, label: str, object_id: str) -> int | None:
        """The version of a record now, or None when it does not exist."""
        ...

    def revert(self, change: Change) -> int | None:
        """Undoes one change through the reverter of the model. Gives the new version."""
        ...

    def reapply(self, change: Change) -> int | None:
        """Applies one change again through the reverter of the model. Gives the new version."""
        ...

    def find_run(self, id: str) -> Run | None: ...

    def find_retry(self, actor: str, client_id: str) -> Run | None: ...

    def save_run(self, run: Run) -> None: ...


@dataclass(eq=False, repr=False)
class OpenCommand:
    """A command that is open while a write runs. `record()` adds its changes to it.

    The log row is written at the first change, in the transaction of the write, so a write
    that changes nothing makes no log row.
    """

    store: Store
    _: KW_ONLY
    command: str
    scope: str
    actor: str
    group: str | None = None
    client_id: str | None = None
    if_match: int | None = None
    # The user of a host write. A 409 answer names the last writer only when this user may know it.
    user: Any = None
    seq: int | None = field(default=None, init=False)
    _log: Any = field(default=None, init=False)

    def add(self, change: Change) -> None:
        if self._log is None:
            self._log, self.seq = self.store.append_log(
                scope=self.scope,
                command=self.command,
                actor=self.actor,
                group=self.group,
                client_id=self.client_id,
            )
        self.store.add_change(self._log, change)


_current: ContextVar[OpenCommand | None] = ContextVar("scribe_command", default=None)


def current_command() -> OpenCommand | None:
    """The open command, or None (a job or a console task)."""
    return _current.get()


@contextmanager
def opened(command: OpenCommand) -> Iterator[OpenCommand]:
    token = _current.set(command)
    try:
        yield command
    finally:
        _current.reset(token)


def record_change(change: Change) -> None:
    """Adds a change to the open command. With no open command, it does nothing (ADR 0010)."""
    command = _current.get()
    if command is not None:
        command.add(change)


def diff(
    before: dict[str, Any] | None, after: dict[str, Any] | None
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """An update keeps only the changed fields. `version` is not a field of the change."""
    if before is None or after is None:
        return before, after
    names = [n for n in after if n != "version" and before.get(n) != after[n]]
    return {n: before.get(n) for n in names}, {n: after[n] for n in names}

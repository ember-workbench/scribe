"""The `Command` base class and the registry of commands (ADR 0018)."""

from __future__ import annotations

import inspect
import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Any, ClassVar, TypeVar

from .hooks import check_hook, permits
from .protocol import not_found

#: The id of the protocol (ADR 0009): a letter, then letters, digits, dots and underscores.
ID = re.compile(r"[a-z][A-Za-z0-9_.]{0,199}")


@dataclass
class RunContext:
    """What a command gets when it runs.

    `user` is the host user (None in a job that runs in another process). `actor` is the id
    of the user in the log. `session` is the database session of the stack, if it has one.
    """

    args: dict[str, Any]
    context: dict[str, str]
    user: Any
    actor: str
    if_match: int | None = None
    session: Any = None


class Command:
    """The base class of a command (ADR 0018).

    A subclass sets its catalog entry as class attributes and does its work in `run`:

        @registry.register
        class RenameNote(Command):
            id = "note.rename"
            title = "Rename the note"
            needs = ["note"]
            arguments = {"type": "object", "properties": {"title": {"type": "string"}}}
            undoable = True

            def run(self, ctx: RunContext) -> None: ...

    A generator `run` is a job (ADR 0013): it yields the progress (0 to 1) and returns the
    result. `options(ctx, step, q)` gives the options of a step as a list (or a sliceable
    query) of `{label, value, kind?, preview?}`. `allowed(user, context)` is the policy hook
    (ADR 0012): a method, or a hook such as `allowed = permissions("notes.delete_note")`. An
    empty answer refuses, such as False or None.
    `scope` is the scope of the writes without a scope in `X-Command`; override `scope_for`
    for a scope that depends on the run. The server makes a new instance for each call.
    """

    id: ClassVar[str]
    title: ClassVar[str]
    needs: ClassVar[Sequence[str]] = ()
    arguments: ClassVar[dict[str, Any]] = {"type": "object", "properties": {}}
    steps: ClassVar[list[dict[str, Any]] | None] = None
    undoable: ClassVar[bool] = False
    section: ClassVar[str | None] = None
    aliases: ClassVar[list[str] | None] = None
    keys: ClassVar[list[str] | None] = None
    scope: ClassVar[str | None] = None

    def run(self, ctx: RunContext) -> Any:
        """The work of the command. Gives the result of the run (a JSON value), or None."""
        raise NotImplementedError

    def allowed(self, user: Any, context: dict[str, str]) -> bool:
        """The policy hook. The default allows every user."""
        return True

    def options(self, ctx: RunContext, step: str, q: str) -> Sequence[dict[str, Any]]:
        """The options of a step for the typed text `q`. The server cuts them into pages."""
        return []

    def scope_for(self, ctx: RunContext) -> str | None:
        return self.scope

    @property
    def is_job(self) -> bool:
        return inspect.isgeneratorfunction(type(self).run)

    def allows(self, user: Any, context: dict[str, str]) -> bool:
        return permits(self.allowed(user, context), f'The hook `allowed` of "{self.id}"')

    def resource(self) -> dict[str, Any]:
        attributes: dict[str, Any] = {"title": self.title}
        for name in ("section", "aliases", "keys"):
            if getattr(self, name) is not None:
                attributes[name] = getattr(self, name)
        attributes["needs"] = list(self.needs)
        attributes["arguments"] = self.arguments
        if self.steps is not None:
            attributes["steps"] = self.steps
        attributes["undoable"] = self.undoable
        return {"type": "commands", "id": self.id, "attributes": attributes}


C = TypeVar("C", bound=type[Command])


class Registry:
    """The command classes of a host, in the order of registration.

    It refuses an id that the protocol does not allow, a second class with the same id, a
    class with no title, a class with no `run` and an `allowed` that is not a function. In a stack
    that cannot wait for it, it also refuses an `async` policy hook. `get(id)` and iteration give
    new instances.
    """

    def __init__(self) -> None:
        self.commands: dict[str, type[Command]] = {}

    def register(self, command: C) -> C:
        """Adds a command class, and gives it back. Use it as a class decorator."""
        name = command.__name__
        id = getattr(command, "id", None)
        if not isinstance(id, str) or not ID.fullmatch(id):
            raise TypeError(f'Registry: {name} has a bad id "{id}".')
        other = self.commands.get(id)
        if other is not None:
            raise TypeError(f'Registry: {name} and {other.__name__} have the same id "{id}".')
        if not isinstance(getattr(command, "title", None), str) or not command.title:
            raise TypeError(f'Registry: "{id}" has no title.')
        if command.run is Command.run:
            raise TypeError(f'Registry: "{id}" has no run.')
        check_hook(f'Registry: "{id}"', "allowed", command.allowed)
        self.commands[id] = command
        return command

    def get(self, id: str) -> Command:
        """A new instance of the command class of `id`."""
        if id not in self.commands:
            raise not_found(f"Command {id}")
        return self.commands[id]()

    def __contains__(self, id: object) -> bool:
        return id in self.commands

    def __iter__(self) -> Iterator[Command]:
        return (command() for command in self.commands.values())


registry = Registry()

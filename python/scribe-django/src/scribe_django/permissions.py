"""Policy hooks (ADR 0012). A hook is `allowed(user, context) -> bool`."""

from __future__ import annotations

from typing import Any


class permissions:
    """A hook that allows a user with each of the Django permissions:

        class PurgeNotes(Command):
            allowed = permissions("notes.delete_note")

    It is a callable object, not a function, so a class attribute does not bind it to the
    command instance.
    """

    def __init__(self, *perms: str) -> None:
        self.perms = perms

    def __call__(self, user: Any, context: dict[str, str]) -> bool:
        return bool(user is not None and user.has_perms(self.perms))

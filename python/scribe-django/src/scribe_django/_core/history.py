"""What a user may read of the command log (ADR 0019)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from .log import LoggedCommand


def own_actor(user: Any, actor: Callable[[Any], str]) -> str | None:
    """The id of the user in the log, or None for a request with no user.

    `None` as a text is no id: the default `actor` function gives it for a user with no id.
    """
    if user is None or getattr(user, "is_authenticated", True) is False:
        return None
    own = str(actor(user))
    return None if own in ("", "None") else own


class HistoryReader:
    """The log rows that one user may read, for one request.

    `hook(user, scope)` is the policy hook of the history. It runs one time for each scope. Only
    the answer `True` permits the rows of other users: an `async` hook gives a coroutine, and that
    is no answer. A request with no user has no own rows.
    """

    def __init__(self, user: Any, own: str | None, hook: Callable[[Any, str], bool] | None):
        self.user = user
        self.own = own
        self.hook = hook
        self._answers: dict[str, bool] = {}

    def reads_all(self, scope: str) -> bool:
        """True when the user may read the log rows of all users in the scope."""
        if scope not in self._answers:
            answer = self.hook(self.user, scope) if self.hook else False
            self._answers[scope] = answer is True
        return self._answers[scope]

    def reads(self, actor: str, scope: str) -> bool:
        """True for an own log row, and for one in a scope that the app permits."""
        return (self.own is not None and actor == self.own) or self.reads_all(scope)

    def readable(self, members: list[LoggedCommand]) -> list[LoggedCommand]:
        """The log rows of a history entry that the user may read."""
        return [member for member in members if self.reads(member.actor, member.scope)]

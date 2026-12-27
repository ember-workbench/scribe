"""The answers of the policy hooks (ADR 0012).

A hook is a function of the host that gives True or False (`allowed`) or a filter (`filter`). The
service calls it from a worker thread or from a plain view. So a stack that has an event loop gives
`set_waiter()` a function that waits for an `async` hook. With no such function, an `async` hook is
an error: a coroutine is no answer.
"""

from __future__ import annotations

import inspect
from collections.abc import Awaitable, Callable
from typing import Any

Waiter = Callable[[Awaitable[Any]], Any]

_waiter: Waiter | None = None


def set_waiter(waiter: Waiter) -> None:
    """Sets how this stack waits for an `async` hook."""
    global _waiter
    _waiter = waiter


def is_async(hook: Any) -> bool:
    """True for an `async def`, a partial of one, and an object whose `__call__` is one."""
    return any(
        inspect.iscoroutinefunction(function) or inspect.isasyncgenfunction(function)
        for function in (hook, getattr(hook, "__call__", None))
    )


def check_hook(owner: str, name: str, hook: Any) -> None:
    """Refuses an `async` hook in a stack that cannot wait for it."""
    if _waiter is None and is_async(hook):
        raise TypeError(f"{owner} has an `async` hook `{name}`. Make it a plain function.")


def settled(answer: Any, name: str) -> Any:
    """The answer of a hook. It waits for the answer of an `async` hook."""
    if not inspect.isawaitable(answer):
        return answer
    if _waiter is not None:
        return _waiter(answer)
    if inspect.iscoroutine(answer):
        answer.close()
    raise TypeError(f"{name} gave an awaitable. Make the hook a plain function.")


def permits(answer: Any, name: str) -> bool:
    """True when a policy hook gave True. An empty answer, such as None, refuses.

    Another answer is an error. Many objects are always true, for example a method that the hook
    did not call, so such an answer says nothing about the user.
    """
    answer = settled(answer, name)
    if answer is True or not answer:
        return answer is True
    raise TypeError(f"{name} must give True or False. It gave: {type(answer).__name__}.")

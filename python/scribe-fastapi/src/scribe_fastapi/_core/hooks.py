"""The answers of the policy hooks (ADR 0012).

A hook is a function of the host that says yes or no (`allowed`, `reads_all_history`) or gives a
filter (`filter`). The service calls it from a worker thread or from a plain view. So a stack that
has an event loop gives `set_waiter()` a function that waits for an `async` hook. With no such
function, an `async` hook is an error: a coroutine is no answer.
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
    """The answer of a hook. It waits for the answer of an `async` hook. A coroutine or an async
    generator is never an answer, because each of them is always true.
    """
    while inspect.isawaitable(answer):
        if _waiter is None:
            if inspect.iscoroutine(answer):
                answer.close()
            raise TypeError(f"{name} gave an awaitable. Make the hook a plain function.")
        answer = _waiter(answer)
    if inspect.isasyncgen(answer):
        raise TypeError(f"{name} gave an async generator. Give True or False.")
    return answer


def permits(answer: Any, name: str) -> bool:
    """True when a policy hook says yes: True, or a value that counts as true, such as a record.
    False, None and each empty value refuse.
    """
    return bool(settled(answer, name))

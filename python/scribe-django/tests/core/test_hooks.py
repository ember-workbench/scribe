"""The answer of a policy hook (ADR 0012), with no web framework. Django has no `async` hooks."""

import functools
from collections.abc import Awaitable

import pytest

from scribe_django._core.commands import Command, Registry
from scribe_django._core.hooks import is_async, permits, settled
from scribe_django._core.search import SearchIndex
from scribe_django._core.tokens import TokenConfig
from scribe_django.permissions import permissions


async def yes(*args):
    return True


async def steps(*args):
    yield True


class AsyncObject:
    async def __call__(self, *args):
        return True


ASYNC_HOOKS = [yes, steps, AsyncObject(), functools.partial(yes, "ada")]


@pytest.mark.parametrize("hook", ASYNC_HOOKS)
def test_an_async_hook(hook):
    assert is_async(hook)


@pytest.mark.parametrize("hook", [None, len, lambda: True, permissions("a.b"), Command.allowed])
def test_a_hook_that_is_not_async(hook):
    assert not is_async(hook)


@pytest.mark.parametrize("hook", ASYNC_HOOKS)
def test_the_registry_refuses_a_command_with_an_async_policy_hook(hook):
    # A function in a class is a method. The other hooks are objects, as `permissions()` is.
    class RenameNote(Command):
        id = "note.rename"
        title = "Rename the note"
        allowed = hook

        def run(self, ctx):
            return None

    registry = Registry()
    with pytest.raises(TypeError, match='"note.rename" has an `async` hook `allowed`'):
        registry.register(RenameNote)
    assert "note.rename" not in registry


def test_the_registry_refuses_an_async_policy_hook_of_a_parent_class():
    class NoteCommand(Command):
        async def allowed(self, user, context):
            return True

    class RenameNote(NoteCommand):
        id = "note.rename"
        title = "Rename the note"

        def run(self, ctx):
            return None

    with pytest.raises(TypeError, match="async"):
        Registry().register(RenameNote)


@pytest.mark.parametrize("name", ["allowed", "filter"])
def test_the_configuration_of_tokens_and_of_an_index_refuses_an_async_hook(name):
    with pytest.raises(TypeError, match=f"TokenConfig has an `async` hook `{name}`"):
        TokenConfig(**{"keys": {}, "indexes": [], "filter": lambda user: {}, name: yes})
    with pytest.raises(TypeError, match=f"SearchIndex has an `async` hook `{name}`"):
        SearchIndex(table="books", strategy="fts", searchable=["title"], **{name: yes})


def test_true_permits_and_false_refuses():
    assert permits(True, "allowed") is True
    assert permits(False, "allowed") is False


@pytest.mark.parametrize("answer", [None, 0, "", [], {}])
def test_an_empty_answer_refuses(answer):
    assert permits(answer, "allowed") is False


@pytest.mark.parametrize("answer", [1, "yes", [0], object(), len, "no".upper, (n for n in [1])])
def test_another_answer_is_an_error(answer):
    with pytest.raises(TypeError, match="`allowed` must give True or False. It gave: "):
        permits(answer, "`allowed`")


def test_an_awaitable_answer_is_an_error(recwarn):
    class Later(Awaitable):
        def __await__(self):
            yield

    for answer in (yes(), Later()):
        with pytest.raises(TypeError, match="`allowed` gave an awaitable"):
            permits(answer, "`allowed`")
        with pytest.raises(TypeError, match="`filter` gave an awaitable"):
            settled(answer, "`filter`")
    assert [w for w in recwarn if "never awaited" in str(w.message)] == []


def test_settled_gives_another_value_back():
    assert settled({"field": "owner"}, "`filter`") == {"field": "owner"}
    assert settled(None, "`filter`") is None

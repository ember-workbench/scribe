"""The answer of a policy hook (ADR 0012), with no web framework. Django has no `async` hooks."""

import functools
from collections.abc import Awaitable

import pytest

from scribe_django._core.commands import Command, Registry
from scribe_django._core.hooks import is_async, permits, settled
from scribe_django._core.search import SearchIndex
from scribe_django._core.service import Config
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
    with pytest.raises(TypeError, match=r'"note.rename" has an `async` hook `allowed`'):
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


@pytest.mark.parametrize("answer", [True, 1, "admin", [0], object()])
def test_a_value_that_counts_as_true_permits(answer):
    assert permits(answer, "`allowed`") is True


@pytest.mark.parametrize("answer", [False, None, 0, "", [], {}])
def test_an_empty_answer_refuses(answer):
    assert permits(answer, "`allowed`") is False


def test_a_generator_is_an_error():
    for answer in (steps(), (item for item in [True])):
        with pytest.raises(TypeError, match="`allowed` gave a generator"):
            permits(answer, "`allowed`")


@pytest.mark.parametrize("hook", [False, 0, "", True, {}])
def test_a_hook_that_is_not_a_function_is_an_error(hook):
    class RenameNote(Command):
        id = "note.rename"
        title = "Rename the note"
        allowed = hook

        def run(self, ctx):
            return None

    with pytest.raises(TypeError, match=r'"note.rename" has a hook `allowed` that is not a func'):
        Registry().register(RenameNote)
    for name in ("allowed", "filter"):
        with pytest.raises(TypeError, match=f"TokenConfig has a hook `{name}` that is not a func"):
            TokenConfig(**{"keys": {}, "indexes": [], "filter": lambda user: {}, name: hook})
        with pytest.raises(TypeError, match=f"SearchIndex has a hook `{name}` that is not a func"):
            SearchIndex(table="books", strategy="fts", searchable=["title"], **{name: hook})
    with pytest.raises(TypeError, match="`reads_all_history` that is not a function"):
        Config(registry=Registry(), actor=str, reads_all_history=hook)


def test_a_class_in_the_place_of_an_allowed_hook_is_an_error():
    class Policy:
        def __init__(self, *args):
            pass

    class RenameNote(Command):
        id = "note.rename"
        title = "Rename the note"
        allowed = Policy

        def run(self, ctx):
            return None

    with pytest.raises(TypeError, match=r'"note.rename" has a class as the hook `allowed`'):
        Registry().register(RenameNote)
    with pytest.raises(TypeError, match="TokenConfig has a class as the hook `allowed`"):
        TokenConfig(keys={}, indexes=[], filter=lambda user: {}, allowed=Policy)
    with pytest.raises(TypeError, match="SearchIndex has a class as the hook `allowed`"):
        SearchIndex(table="books", strategy="fts", searchable=["title"], allowed=Policy)


@pytest.mark.parametrize("hook", [type("Policy", (), {}), False, yes])
def test_the_registry_checks_the_hook_of_a_class_whose_parent_has_one(hook):
    class NoteCommand(Command):
        id = "note.rename"
        title = "Rename the note"

        def allowed(self, user, context):
            return user is not None

        def run(self, ctx):
            return None

    registry = Registry()
    with pytest.raises(TypeError, match=r'"note.rename" has .* hook `allowed`'):
        registry.register(type("RenameNote", (NoteCommand,), {"allowed": hook}))
    assert "note.rename" not in registry


def test_a_class_that_gives_a_yes_or_a_no_is_a_hook():
    class SignedIn:
        def __init__(self, user):
            self.user = user

        def __bool__(self):
            return self.user is not None

    for hook in (bool, SignedIn):
        index = SearchIndex(table="books", strategy="fts", searchable=["title"], allowed=hook)
        assert permits(index.allowed("ada"), "`allowed`") is True
        assert permits(index.allowed(None), "`allowed`") is False
    assert Config(registry=Registry(), actor=str).actor("ada") == "ada"


def test_an_async_actor_function_is_an_error():
    with pytest.raises(TypeError, match="Config has an `async` hook `actor`"):
        Config(registry=Registry(), actor=yes)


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

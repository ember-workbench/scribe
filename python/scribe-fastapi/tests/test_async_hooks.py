"""An `async` policy hook on FastAPI (ADR 0012): the server waits for its answer."""

import asyncio
import threading

import pytest
from anyio import to_thread
from fastapi.concurrency import run_in_threadpool
from fastapi.testclient import TestClient

from scribe_fastapi import Command, Registry, SearchIndex, TokenConfig, registry
from tests.conformance.app import make_app
from tests.conftest import Api

TOKEN = {"data": {"attributes": {"provider": "algolia", "index": "books"}}}
SEARCH = {"data": [{"attributes": {"index": "books", "query": {"q": "dune"}}}]}


async def only_ada(user, *args):
    await asyncio.sleep(0)
    return user == "ada"


def test_the_registry_takes_a_command_with_an_async_policy_hook():
    class Hello(Command):
        id = "hello"
        title = "Hello"

        async def allowed(self, user, context):
            return user == "ada"

        def run(self, ctx):
            return "hello"

    assert Registry().register(Hello) is Hello


def test_each_route_waits_for_the_policy_hook_of_a_command(api, monkeypatch):
    seen = []

    async def allowed(self, user, context):
        seen.append((user, context, threading.current_thread() is loop_thread))
        return await only_ada(user)

    async def thread():
        return threading.current_thread()

    loop_thread = api.client.portal.call(thread)
    for name in ("admin.purge", "note.open"):
        monkeypatch.setattr(registry.commands[name], "allowed", allowed)

    def listed(user):
        return "admin.purge" in api.get("/commands", user=user).text

    assert (listed("ada"), listed("bob")) == (True, False)
    options = "/commands/note.open/options?filter[step]=note"
    assert [api.get(options, user=u).status_code for u in ("ada", "bob")] == [200, 403]
    assert [api.run("admin.purge", user=u).status_code for u in ("bob", "ada")] == [403, 201]
    [entry] = api.history()
    assert [api.undo(entry["id"], user=u).status_code for u in ("bob", "ada")] == [403, 201]
    assert [api.undo(entry["id"], redo=True, user=u).status_code for u in ("bob", "ada")] == [
        403, 201]
    # The hook runs on the event loop of the app, so it can use the async clients of the app.
    assert {on_loop for _, _, on_loop in seen} == {True}


def test_the_routes_for_search_wait_for_the_policy_hooks(monkeypatch):
    from scribe_fastapi import router

    queries = []
    monkeypatch.setattr(router, "_execute", lambda session: lambda sql, params: queries.append(
        (sql, params)) or [])

    async def owner(user):
        return {"field": "title", "op": "eq", "value": f"of {user}"}

    books = SearchIndex(table="books", strategy="fts", searchable=["title"],
                        allowed=only_ada, filter=owner)
    app, scribe = make_app("sqlite://", search={"books": books})
    scribe.config.tokens = TokenConfig(keys={"algolia": "key"}, indexes=["books"],
                                       filter=owner, allowed=only_ada)
    with TestClient(app) as client:
        api = Api(client)
        assert api.post("/search-tokens", TOKEN, user="bob").status_code == 403
        assert api.post("/search-tokens", TOKEN).status_code == 201
        assert api.post("/search-results", SEARCH, user="bob").status_code == 403
        assert queries == []
        assert api.post("/search-results", SEARCH).status_code == 200
        assert all("of ada" in params.values() for _, params in queries)
        assert queries


@pytest.mark.parametrize("answer, status", [(None, 403), (0, 403), ("", 403), ("admin", 201)])
def test_an_async_hook_has_the_rule_of_a_plain_hook(api, monkeypatch, answer, status):
    async def later(self, user, context):
        return answer

    for hook in (later, lambda self, user, context: answer):
        monkeypatch.setattr(registry.commands["nav.home"], "allowed", hook)
        assert api.run("nav.home").status_code == status


def test_a_coroutine_that_an_async_hook_gives_is_no_answer(api, monkeypatch):
    async def forgot(self, user, context):
        return only_ada(user)

    monkeypatch.setattr(registry.commands["admin.purge"], "allowed", forgot)
    assert api.run("admin.purge", user="bob").status_code == 403
    assert api.run("admin.purge").status_code == 201


def test_an_async_generator_permits_nothing(api, monkeypatch):
    async def steps(self, user, context):
        yield True

    monkeypatch.setattr(registry.commands["admin.purge"], "allowed", steps)
    with pytest.raises(TypeError, match="gave an async generator"):
        api.run("admin.purge")
    assert len(api.titles()) == 3


def test_the_server_waits_for_the_hook_of_the_history(api):
    async def hook(user, scope):
        return (user, scope) == ("bob", "notes:1")

    api.scribe.config.reads_all_history = hook
    api.run("note.rename", {"title": "A2"}, {"note": "1"})
    assert len(api.history("bob")) == 1
    api.scribe.config.reads_all_history = only_ada
    assert api.history("bob") == []


def test_the_hook_of_the_history_needs_true(api):
    async def hook(user, scope):
        return "yes"

    api.scribe.config.reads_all_history = hook
    api.run("note.rename", {"title": "A2"}, {"note": "1"})
    assert api.history("bob") == []


def test_an_error_of_an_async_hook_permits_nothing(api, monkeypatch):
    async def allowed(self, user, context):
        raise LookupError("no answer")

    monkeypatch.setattr(registry.commands["admin.purge"], "allowed", allowed)
    with pytest.raises(LookupError):
        api.run("admin.purge")
    assert len(api.titles()) == 3


def test_an_async_hook_can_use_a_thread_when_each_thread_waits_for_a_hook(api, monkeypatch):
    """Each route has a thread of the pool while it waits. The hook needs one more thread."""

    async def allowed(self, user, context):
        return await run_in_threadpool(lambda: user == "ada")

    async def size(tokens=None):
        limiter = to_thread.current_default_thread_limiter()
        if tokens is not None:
            limiter.total_tokens = tokens
        return limiter.total_tokens

    async def runs():
        """Three runs at the same time, with one thread in the pool."""
        send = [
            run_in_threadpool(lambda: api.scribe._call(
                lambda s: s.run("ada", {"data": {"attributes": {"command": "nav.home"}}},
                                lambda name: None)))
            for _ in range(3)
        ]
        return await asyncio.wait_for(asyncio.gather(*send), 10)

    monkeypatch.setattr(registry.commands["nav.home"], "allowed", allowed)
    before = api.client.portal.call(size)
    api.client.portal.call(size, 1)
    try:
        replies = api.client.portal.call(runs)
        assert api.client.portal.call(size) == 1
    finally:
        api.client.portal.call(size, before)
    assert [reply.status for reply in replies] == [201, 201, 201]

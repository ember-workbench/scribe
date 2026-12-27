"""A policy hook that gives no boolean permits nothing, in each route that asks it."""

import pytest

from scribe_django import registry
from scribe_django._core.search import SearchIndex
from tests.conformance.notes import commands
from tests.conformance.notes.models import Note


async def later(*args):
    return True


# The registry cannot see that these give an awaitable, or an object, when they run.
ANSWERS = [lambda *args: later(), lambda *args: object(), lambda *args: later]
TOKEN = {"data": {"attributes": {"provider": "algolia", "index": "books"}}}
SEARCH = {"data": [{"attributes": {"index": "books", "query": {"q": "dune"}}}]}


@pytest.fixture(params=ANSWERS)
def hook(request, api):
    api.client.raise_request_exception = False
    return request.param


def test_a_command(api, hook, monkeypatch):
    api.run("admin.purge")
    [entry] = api.history()
    monkeypatch.setattr(registry.commands["admin.purge"], "allowed", hook)
    monkeypatch.setattr(registry.commands["note.open"], "allowed", hook)
    assert api.get("/commands").status_code == 500
    assert api.get("/commands/note.open/options?filter[step]=note").status_code == 500
    assert api.undo(entry["id"]).status_code == 500
    assert Note.objects.count() == 0
    monkeypatch.undo()
    assert api.undo(entry["id"]).status_code == 201
    monkeypatch.setattr(registry.commands["admin.purge"], "allowed", hook)
    assert api.undo(entry["id"], redo=True).status_code == 500
    assert api.run("admin.purge").status_code == 500
    assert Note.objects.count() == 3


def test_a_search_token(api, hook, monkeypatch):
    monkeypatch.setattr(commands.TOKENS, "allowed", hook)
    assert api.post("/search-tokens", TOKEN).status_code == 500


def test_a_search(api, hook, monkeypatch, settings):
    from scribe_django import views

    statements = []
    monkeypatch.setattr(views, "execute", lambda sql, params: statements.append(sql) or [])
    index = {"table": "books", "strategy": "fts", "searchable": ["title"]}
    for option in ("allowed", "filter"):
        books = SearchIndex(**index, **{option: hook})
        settings.SCRIBE = {**settings.SCRIBE, "SEARCH": {"books": books}}
        assert api.post("/search-results", SEARCH).status_code == 500
    assert statements == []

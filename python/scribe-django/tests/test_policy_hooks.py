"""What a policy hook says with each kind of answer, in each route that asks it."""

import pytest

from scribe_django import registry
from scribe_django._core.search import SearchIndex
from tests.conformance.notes import commands
from tests.conformance.notes.models import Note


async def later(*args):
    return True


async def steps(*args):
    yield True


# The registry cannot see that these give a coroutine or an async generator when they run.
ANSWERS = [lambda *args: later(), lambda *args: steps()]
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


@pytest.mark.parametrize(
    "answer, status",
    [
        (None, 403),
        (0, 403),
        ("", 403),
        ([], 403),
        ("admin", 201),
        (1, 201),
    ],
)
def test_an_empty_answer_refuses_and_a_record_permits(api, monkeypatch, settings, answer, status):
    from scribe_django import views

    monkeypatch.setattr(registry.commands["nav.home"], "allowed", lambda *args: answer)
    monkeypatch.setattr(commands.TOKENS, "allowed", lambda *args: answer)
    monkeypatch.setattr(views, "execute", lambda sql, params: [])
    books = SearchIndex(
        table="books", strategy="fts", searchable=["title"], allowed=lambda user: answer
    )
    settings.SCRIBE = {**settings.SCRIBE, "SEARCH": {"books": books}}
    assert api.run("nav.home").status_code == status
    assert ("nav.home" in api.get("/commands").text) is (status == 201)
    assert api.post("/search-tokens", TOKEN).status_code == status
    assert api.post("/search-results", SEARCH).status_code == {201: 200}.get(status, status)


def test_an_async_hook_of_the_history_is_an_error(api, settings):
    api.client.raise_request_exception = False
    api.run("nav.home")
    settings.SCRIBE = {**settings.SCRIBE, "READS_ALL_HISTORY": later}
    assert api.get("/history-entries?filter[scope]=notes:1", user="bob").status_code == 500


def test_a_hook_that_is_false_at_the_call_permits_nothing(api, monkeypatch, settings):
    from scribe_django import views

    statements = []
    api.client.raise_request_exception = False
    monkeypatch.setattr(views, "execute", lambda sql, params: statements.append(sql) or [])
    books = SearchIndex(table="books", strategy="fts", searchable=["title"])
    books.allowed = False
    settings.SCRIBE = {**settings.SCRIBE, "SEARCH": {"books": books}}
    monkeypatch.setattr(commands.TOKENS, "allowed", False)
    assert api.post("/search-tokens", TOKEN).status_code == 500
    assert api.post("/search-results", SEARCH).status_code == 500
    assert statements == []


def test_an_async_actor_function_writes_no_log_row(api, settings):
    from scribe_django.models import CommandLog

    settings.SCRIBE = {**settings.SCRIBE, "ACTOR": later}
    api.client.raise_request_exception = False
    assert api.run("note.create", {"title": "Delta"}).status_code == 500
    assert CommandLog.objects.count() == 0
    assert Note.objects.count() == 3

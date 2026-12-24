"""The search route of Django. The checks run before any SQL, so SQLite is enough here."""

import pytest
from django.db import DataError, OperationalError

from scribe_django import views
from scribe_django._core.search import SearchIndex


def searches(*items):
    return {"data": [{"type": "searches", "attributes": item} for item in items]}


def test_the_search_route_checks_the_index_and_the_query(api, settings):
    books = SearchIndex(table="books", strategy="fts", searchable=["title"],
                        allowed=lambda user: user.pk != "bob")
    settings.SCRIBE = {**settings.SCRIBE, "SEARCH": {"books": books}}
    missing = api.post("/search-results", searches({"index": "nope", "query": {"q": ""}}))
    assert missing.status_code == 404
    assert missing.json()["errors"][0]["source"] == {"pointer": "/data/0/attributes/index"}
    query = {"q": "", "filter": {"field": "colour", "op": "eq", "value": "red"}}
    bad = api.post("/search-results", searches({"index": "books", "query": query}))
    assert (bad.status_code, bad.json()["errors"][0]["code"]) == (422, "invalid-arguments")
    refused = api.post("/search-results", searches({"index": "books", "query": {"q": ""}}),
                       user="bob")
    assert refused.status_code == 403


class FailingConnection:
    """A connection whose statements fail with `error`."""

    def __init__(self, error):
        self.error = error

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql, params):
        raise self.error


def test_a_statement_that_postgres_refuses_gives_422(api, settings, monkeypatch):
    books = SearchIndex(table="books", strategy="fts", searchable=["title"], facets=["year"])
    settings.SCRIBE = {**settings.SCRIBE, "SEARCH": {"books": books}}
    query = {"q": "", "filter": {"field": "year", "op": "eq", "value": "x"}}
    body = searches({"index": "books", "query": query})
    monkeypatch.setattr(views, "connection", FailingConnection(DataError("bad integer")))
    refused = api.post("/search-results", body)
    error = refused.json()["errors"][0]
    assert (refused.status_code, error["code"]) == (422, "invalid-arguments")
    assert (error["title"], error["detail"]) == ("The search failed", "bad integer")
    # A database that does not answer is not an error of the query.
    monkeypatch.setattr(views, "connection", FailingConnection(OperationalError("no answer")))
    with pytest.raises(OperationalError):
        api.post("/search-results", body)

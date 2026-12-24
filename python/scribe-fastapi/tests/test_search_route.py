"""The search route of FastAPI. The checks run before any SQL, so SQLite is enough here."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import DataError, OperationalError
from sqlalchemy.orm import Session

from scribe_fastapi import SearchIndex
from tests.conftest import Api
from tests.conformance.app import make_app


def searches(*items):
    return {"data": [{"type": "searches", "attributes": item} for item in items]}


@pytest.fixture
def search_api():
    books = SearchIndex(table="books", strategy="fts", searchable=["title"],
                        allowed=lambda user: user != "bob")
    app, _ = make_app("sqlite://", search={"books": books})
    with TestClient(app) as client:
        yield Api(client)


def test_the_search_route_checks_the_index_and_the_query(search_api):
    missing = search_api.post("/search-results", searches({"index": "nope", "query": {"q": ""}}))
    assert missing.status_code == 404
    assert missing.json()["errors"][0]["source"] == {"pointer": "/data/0/attributes/index"}
    query = {"q": "", "filter": {"field": "colour", "op": "eq", "value": "red"}}
    bad = search_api.post("/search-results", searches({"index": "books", "query": query}))
    assert (bad.status_code, bad.json()["errors"][0]["code"]) == (422, "invalid-arguments")
    refused = search_api.post("/search-results",
                              searches({"index": "books", "query": {"q": ""}}), user="bob")
    assert refused.status_code == 403


class FailingConnection:
    """A connection whose statements fail with `error`."""

    def __init__(self, error):
        self.error = error

    def exec_driver_sql(self, sql, params):
        raise self.error


def test_a_statement_that_postgres_refuses_gives_422(search_api, monkeypatch):
    def fail(kind, message):
        error = kind("SELECT 1", {}, Exception(message))
        monkeypatch.setattr(Session, "connection", lambda self: FailingConnection(error))

    body = searches({"index": "books", "query": {"q": ""}})
    fail(DataError, "bad integer")
    refused = search_api.post("/search-results", body)
    error = refused.json()["errors"][0]
    assert (refused.status_code, error["code"]) == (422, "invalid-arguments")
    assert (error["title"], error["detail"]) == ("The search failed", "bad integer")
    # A database that does not answer is not an error of the query.
    fail(OperationalError, "no answer")
    with pytest.raises(OperationalError):
        search_api.post("/search-results", body)

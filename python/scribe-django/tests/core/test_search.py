"""The search SQL builder and the search route of the core, with no database (ADR 0071)."""

import json

import pytest

from scribe_django._core.commands import Registry
from scribe_django._core.protocol import ScribeError
from scribe_django._core.search import (
    Params,
    SearchIndex,
    check_query,
    filter_sql,
    search,
)
from scribe_django._core.service import Config, Service

BOOKS = SearchIndex(
    table="books",
    strategy="hybrid",
    searchable=["title", "author"],
    facets=["genre", "author"],
    sortable=["year", "pages"],
    vector="embedding",
)
FIELDS = {"id", "title", "author", "genre", "year", "pages"}


class Recorder:
    """A fake `execute`: it keeps each statement and gives the next canned rows."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls = []

    def __call__(self, sql, params):
        self.calls.append((sql, params))
        return self.answers.pop(0) if self.answers else []


def test_a_filter_tree_is_sql_with_named_parameters():
    params = Params()
    tree = {
        "and": [
            {"field": "genre", "op": "in", "value": ["fantasy", "mystery"]},
            {"or": [{"field": "year", "op": "gte", "value": 1900}, {"and": []}]},
            {"not": {"field": "author", "op": "neq", "value": "Charles Dickens"}},
        ]
    }
    sql = filter_sql(tree, FIELDS, params)
    assert sql == (
        '(t."genre" = ANY(%(p1)s) AND (t."year" >= %(p2)s OR (true))'
        ' AND (NOT t."author" IS DISTINCT FROM %(p3)s))'
    )
    assert params.values == {"p1": ["fantasy", "mystery"], "p2": 1900, "p3": "Charles Dickens"}
    assert filter_sql({"or": []}, FIELDS, Params()) == "(false)"


EMPTY_IN = {"field": "genre", "op": "in", "value": []}
MYSTERY = {"field": "genre", "op": "eq", "value": "mystery"}


@pytest.mark.parametrize(
    ("tree", "sql"),
    [
        ({"or": []}, "(false)"),
        ({"and": []}, "(true)"),
        ({"not": {"or": []}}, "(NOT (false))"),
        ({"not": {"and": []}}, "(NOT (true))"),
        ({"and": [{"or": []}, {"and": []}]}, "((false) AND (true))"),
        ({"or": [{"or": []}, {"or": []}]}, "((false) OR (false))"),
        ({"and": [MYSTERY, {"or": []}]}, '(t."genre" = %(p1)s AND (false))'),
        ({"or": [MYSTERY, {"or": []}]}, '(t."genre" = %(p1)s OR (false))'),
        # An empty list of Postgres has no equal value, so `in` is false and `nin` is true.
        (EMPTY_IN, 't."genre" = ANY(%(p1)s)'),
        ({**EMPTY_IN, "op": "nin"}, 'NOT (t."genre" = ANY(%(p1)s))'),
    ],
)
def test_an_empty_or_matches_nothing_and_an_empty_and_everything(tree, sql):
    assert filter_sql(tree, FIELDS, Params()) == sql


def test_a_filter_on_an_unknown_field_is_a_bad_query():
    with pytest.raises(ScribeError) as caught:
        filter_sql({"field": "colour", "op": "eq", "value": "red"}, FIELDS, Params())
    assert caught.value.status == 422


def test_a_sort_and_a_page_go_in_the_statement():
    rows = [{"doc": json.dumps({"id": 7, "title": "T"}), "score": None}]
    execute = Recorder(rows, [{"n": 12}])
    index = SearchIndex(table="books", strategy="fts", searchable=["title"], sortable=["pages"])
    query = {"q": "", "sort": [{"field": "pages", "direction": "desc"}], "page": 3, "perPage": 5}
    result = search(index, query, execute)
    sql, params = execute.calls[0]
    assert 'ORDER BY t."pages" DESC, t.id' in sql
    assert sql.rstrip().endswith("LIMIT %(p1)s OFFSET %(p2)s")
    assert params == {"p1": 5, "p2": 10}
    assert execute.calls[1][0] == 'SELECT count(*) AS n FROM "books" t '
    assert result["hits"] == [
        {"id": "7", "document": {"id": "7", "title": "T"}, "score": None, "highlights": {}}
    ]
    assert (result["total"], result["page"], result["perPage"]) == (12, 3, 5)


def test_words_match_with_a_prefix_and_typos_and_give_highlights():
    title = "\u0002Dune\u0003 Messiah"
    rows = [{"doc": json.dumps({"id": "1"}), "score": 0.5, "_h_title": title}]
    execute = Recorder(rows, [{"n": 1}])
    index = SearchIndex(table="books", strategy="fts", searchable=["title"])
    result = search(index, {"q": "Dune mess", "highlight": ["title"]}, execute)
    sql, params = execute.calls[0]
    assert "word_similarity" in sql
    assert "dune" in params.values() and "mess:*" in params.values()
    assert result["hits"][0]["highlights"] == {
        "title": [{"text": "Dune", "match": True}, {"text": " Messiah", "match": False}]
    }


def test_a_vector_search_on_an_fts_index_is_unsupported():
    index = SearchIndex(table="books", strategy="fts", searchable=["title"])
    with pytest.raises(ScribeError) as caught:
        search(index, {"q": "", "semantic": {"vector": [1, 0]}}, Recorder())
    assert caught.value.errors[0]["code"] == "unsupported"


def test_a_hybrid_query_fuses_two_lists_and_writes_the_vector_literal():
    execute = Recorder([{"doc": json.dumps({"id": "1"}), "score": 0.1, "total": 4}])
    search(BOOKS, {"q": "dune", "semantic": {"vector": [0.5, -1]}, "highlight": False}, execute)
    sql, params = execute.calls[0]
    assert "fused" in sql and "<=>" in sql
    assert "[0.5,-1]" in params.values()
    assert len(execute.calls) == 1


@pytest.mark.parametrize(
    ("query", "pointer"),
    [
        ({"q": 1}, "/q"),
        ({"q": "", "facets": ["title"]}, "/facets/0"),
        ({"q": "", "fields": ["genre"]}, "/fields/0"),
        ({"q": "", "sort": [{"field": "colour", "direction": "asc"}]}, "/sort/0"),
        ({"q": "", "sort": [{"field": "year", "direction": "up"}]}, "/sort/0"),
        ({"q": "", "page": 0}, "/page"),
        ({"q": "", "perPage": True}, "/perPage"),
        ({"q": "", "perPage": 251}, "/perPage"),
        ({"q": "", "filter": {"field": "colour", "op": "eq", "value": 1}}, "/filter/field"),
        (
            {"q": "", "filter": {"and": [{"field": "year", "op": "like", "value": 1}]}},
            "/filter/and/0/op",
        ),
        ({"q": "", "filter": {"field": "year", "op": "in", "value": 1}}, "/filter/value"),
        ({"q": "", "filter": {"and": "x", "field": "year", "op": "eq", "value": 1}}, "/filter/and"),
        ({"q": "", "filter": {"or": {"field": "year"}}}, "/filter/or"),
        ({"q": "", "filter": {"field": ["year"], "op": "eq", "value": 1}}, "/filter/field"),
        ({"q": "", "filter": {"field": "genre", "op": "eq", "value": {"a": 1}}}, "/filter/value"),
        ({"q": "", "filter": {"field": "genre", "op": "in", "value": [["a"]]}}, "/filter/value"),
        ({"q": "", "filter": {"field": "genre", "op": "eq", "value": "a\0"}}, "/filter/value"),
        ({"q": "", "semantic": "x"}, "/semantic"),
        ({"q": "", "semantic": {"vector": "abc"}}, "/semantic/vector"),
        ({"q": "", "semantic": {"vector": [1], "ratio": "x"}}, "/semantic/ratio"),
        ({"q": "", "semantic": {"vector": [1], "ratio": 2}}, "/semantic/ratio"),
    ],
)
def test_check_query_refuses_a_bad_query(query, pointer):
    with pytest.raises(ScribeError) as caught:
        check_query(BOOKS, query, "/data/0/attributes/query")
    error = caught.value.errors[0]
    assert (caught.value.status, error["code"]) == (422, "invalid-arguments")
    assert error["source"] == {"pointer": f"/data/0/attributes/query{pointer}"}


def test_a_query_with_absent_or_null_parts_runs():
    query = check_query(
        BOOKS,
        {
            "q": "dune",
            "semantic": {"vector": [1, 0], "ratio": None},
            "highlight": [],
            "filter": {"not": {"or": [{"field": "genre", "op": "eq"}, {"and": []}]}},
        },
        "",
    )
    execute = Recorder([{"doc": json.dumps({"id": "1"}), "score": 0.1, "total": 4}])
    result = search(BOOKS, query, execute)
    sql, params = execute.calls[0]
    assert '(NOT (t."genre" = %(p1)s OR (true)))' in sql
    assert params["p1"] is None
    # The default ratio, for the two lists.
    assert [value for value in params.values() if value == 0.5] == [0.5, 0.5]
    # An empty list of highlight fields is no highlight, not each field.
    assert "ts_headline" not in sql
    assert result["hits"][0]["highlights"] == {}


def test_the_stored_tsvector_is_only_for_a_query_on_all_its_fields():
    index = SearchIndex(
        table="books", strategy="fts", searchable=["title", "author"], tsvector="search"
    )
    execute = Recorder([], [{"n": 0}], [], [{"n": 0}])
    search(index, {"q": "dune"}, execute)
    search(index, {"q": "dune", "fields": ["title", "nope"]}, execute)
    assert '(t."search") @@' in execute.calls[0][0]
    assert '(t."search") @@' not in execute.calls[2][0]
    assert "setweight(to_tsvector(" in execute.calls[2][0]
    assert '"nope"' not in execute.calls[2][0]


def service(**index):
    books = SearchIndex(**{**BOOKS.__dict__, **index})
    return Service(Config(registry=Registry(), actor=str, search={"books": books}), store=None)


def body(*searches):
    return {"data": [{"type": "searches", "attributes": s} for s in searches]}


def test_the_route_points_at_an_index_that_does_not_exist():
    with pytest.raises(ScribeError) as caught:
        service().search(
            "ada",
            body({"index": "books", "query": {"q": ""}}, {"index": "nope", "query": {"q": ""}}),
            Recorder(),
        )
    error = caught.value.errors[0]
    assert (caught.value.status, error["code"]) == (404, "not-found")
    assert error["source"] == {"pointer": "/data/1/attributes/index"}


def test_the_route_refuses_an_empty_list():
    with pytest.raises(ScribeError) as caught:
        service().search("ada", {"data": []}, Recorder())
    assert caught.value.status == 422


def test_the_policy_hook_refuses_a_user():
    refuse = service(allowed=lambda user: user != "bob")
    with pytest.raises(ScribeError) as caught:
        refuse.search("bob", body({"index": "books", "query": {"q": ""}}), Recorder())
    assert caught.value.status == 403


def test_the_policy_filter_joins_the_query_filter_with_and():
    owned = service(filter=lambda user: {"field": "genre", "op": "eq", "value": user})
    execute = Recorder([], [{"n": 0}])
    query = {"q": "", "filter": {"field": "year", "op": "lt", "value": 1900}}
    reply = owned.search("ada", body({"index": "books", "query": query}), execute)
    sql, params = execute.calls[0]
    assert '(t."genre" = %(p1)s AND t."year" < %(p2)s)' in sql
    assert params == {"p1": "ada", "p2": 1900, "p3": 20, "p4": 0}
    assert reply.status == 200
    assert reply.body["data"][0]["type"] == "search-results"
    assert reply.body["data"][0]["id"] == "0"

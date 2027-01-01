"""The search SQL on a real Postgres. conftest.py collects this file only when
SCRIBE_DJANGO_PG_URL is set. The table is `books_pytest`, so the conformance app keeps `books`.
"""

import json
import os
from pathlib import Path

import psycopg
import pytest
from psycopg.rows import dict_row

from scribe_django._core.search import SearchIndex, search, tsvector_column_sql

FIXTURE = Path(__file__).resolve().parents[4] / "packages/conformance/fixtures/books.json"
DATA = json.loads(FIXTURE.read_text())
SCHEMA = {k: v for k, v in DATA["schema"].items() if k != "name"}


@pytest.fixture(scope="module")
def execute():
    with psycopg.connect(os.environ["SCRIBE_DJANGO_PG_URL"], autocommit=True) as conn:
        conn.execute("CREATE EXTENSION IF NOT EXISTS vector")
        conn.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
        conn.execute("DROP TABLE IF EXISTS books_pytest")
        conn.execute(
            """CREATE TABLE books_pytest (id text PRIMARY KEY, title text, author text,
               genre text, year integer, pages integer, owner text, embedding vector(64))"""
        )
        with conn.cursor() as cursor:
            cursor.executemany(
                "INSERT INTO books_pytest VALUES (%s, %s, %s, %s, %s, %s, NULL, %s::vector)",
                [
                    (
                        b["id"],
                        b["title"],
                        b["author"],
                        b["genre"],
                        b["year"],
                        b["pages"],
                        str(b["embedding"]).replace(" ", ""),
                    )
                    for b in DATA["books"]
                ],
            )
        conn.execute(tsvector_column_sql("books_pytest", SCHEMA["searchable"]))

        def run(sql, params):
            with conn.cursor(row_factory=dict_row) as cursor:
                cursor.execute(sql, params)
                return cursor.fetchall()

        yield run
        conn.execute("DROP TABLE books_pytest")


def index(strategy, **extra):
    return SearchIndex(table="books_pytest", strategy=strategy, **SCHEMA, **extra)


def ids(result):
    return [hit["id"] for hit in result["hits"]]


def test_fts_with_the_stored_tsvector_finds_a_typo_and_hides_the_column(execute):
    result = search(index("fts", tsvector="search"), {"q": "Frankenstain"}, execute)
    assert "7" in ids(result)
    assert "search" not in result["hits"][0]["document"]
    assert "embedding" not in result["hits"][0]["document"]
    assert search(index("fts"), {"q": "Frankenstain", "typo": False}, execute)["total"] == 0


def test_hybrid_counts_the_fused_list_on_a_page_after_the_last(execute):
    vector = DATA["books"][2]["embedding"]
    query = {"q": "Neuromancer", "semantic": {"vector": vector}}
    first = search(index("hybrid"), query, execute)
    assert ids(first)[0] == "3"
    late = search(index("hybrid"), {**query, "page": 50, "perPage": 5}, execute)
    assert (late["hits"], late["total"]) == ([], first["total"])


def test_a_vector_index_refuses_typed_words(execute):
    with pytest.raises(Exception) as caught:
        search(index("vector"), {"q": "dune"}, execute)
    assert caught.value.errors[0]["code"] == "unsupported"

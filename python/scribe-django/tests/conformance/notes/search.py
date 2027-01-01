"""The `books` index of the conformance app (docs/protocol.md), from the shared fixture."""

import json
from pathlib import Path
from typing import Any

from django.db import connection

from scribe_django._core.search import SearchIndex

FIXTURE = Path(__file__).resolve().parents[5] / "packages/conformance/fixtures/books.json"
_data = json.loads(FIXTURE.read_text())
_schema = {key: value for key, value in _data["schema"].items() if key != "name"}


def may_search(user: Any) -> bool | None:
    """For Bob, the hook gives nothing."""
    return None if user.pk == "bob" else True


INDEXES = {"books": SearchIndex(table="books", strategy="hybrid", allowed=may_search, **_schema)}


def load_books() -> None:
    """Puts the books table back to the fixture rows. The database has `vector` and `pg_trgm`."""
    with connection.cursor() as cursor:
        cursor.execute("CREATE EXTENSION IF NOT EXISTS vector")
        cursor.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
        cursor.execute("DROP TABLE IF EXISTS books")
        cursor.execute(
            """CREATE TABLE books (id text PRIMARY KEY, title text NOT NULL,
               author text NOT NULL, genre text NOT NULL, year integer NOT NULL,
               pages integer NOT NULL, owner text, embedding vector(64))"""
        )
        cursor.executemany(
            "INSERT INTO books (id, title, author, genre, year, pages, embedding)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s::vector)",
            [
                (
                    b["id"],
                    b["title"],
                    b["author"],
                    b["genre"],
                    b["year"],
                    b["pages"],
                    "[" + ",".join(str(v) for v in b["embedding"]) + "]",
                )
                for b in _data["books"]
            ],
        )

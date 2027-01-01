"""The `books` index of the conformance app (docs/protocol.md), from the shared fixture."""

import json
from pathlib import Path

from sqlalchemy.orm import Session

from scribe_fastapi import SearchIndex

FIXTURE = Path(__file__).resolve().parents[4] / "packages/conformance/fixtures/books.json"
_data = json.loads(FIXTURE.read_text())
_schema = {key: value for key, value in _data["schema"].items() if key != "name"}


def may_search(user: str) -> bool | None:
    """For Bob, the hook gives nothing."""
    return None if user == "bob" else True


BOOKS_INDEXES = {
    "books": SearchIndex(table="books", strategy="hybrid", allowed=may_search, **_schema)
}


def load_books(session: Session) -> None:
    """Puts the books table back to the fixture rows. It makes the `vector` and `pg_trgm`
    extensions first, because a new database does not have them."""
    connection = session.connection()
    connection.exec_driver_sql("CREATE EXTENSION IF NOT EXISTS vector")
    connection.exec_driver_sql("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    connection.exec_driver_sql("DROP TABLE IF EXISTS books")
    connection.exec_driver_sql(
        """CREATE TABLE books (id text PRIMARY KEY, title text NOT NULL,
           author text NOT NULL, genre text NOT NULL, year integer NOT NULL,
           pages integer NOT NULL, owner text, embedding vector(64))"""
    )
    connection.exec_driver_sql(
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

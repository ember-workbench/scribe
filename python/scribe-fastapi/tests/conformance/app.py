"""The conformance app of docs/protocol.md on FastAPI and SQLite. Tests only: not in the wheel.

Start it with `uv run uvicorn tests.conformance.app:app --port 4103`. With
`SCRIBE_DATABASE_URL=postgres://…`, it runs on Postgres with the `books` index.
"""

from __future__ import annotations

import os
import tempfile
from collections.abc import Generator
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, Response
from sqlalchemy import create_engine, delete, func, select
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker
from sqlalchemy.pool import StaticPool

from scribe_fastapi import (
    Command,
    Jobs,
    RunContext,
    Scribe,
    SearchIndex,
    TokenConfig,
    registry,
)
from scribe_fastapi._core.jobs import start, step
from scribe_fastapi.models import CommandChange, CommandLog, CommandRun, metadata
from scribe_fastapi.store import SqlStore
from scribe_fastapi.writes import check_version, record, snapshot

from .books import BOOKS_INDEXES, load_books

TITLE = {"type": "string", "minLength": 1, "maxLength": 80}
SCOPE = "notes:1"
START = [(1, "Alpha", "one"), (2, "Beta", "two"), (3, "Gamma", "three")]


class Base(DeclarativeBase):
    pass


class Note(Base):
    __tablename__ = "notes"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    title: Mapped[str]
    body: Mapped[str] = mapped_column(default="")
    version: Mapped[int] = mapped_column(default=1)


def user(x_test_user: str | None = Header(default=None)) -> str:
    """The two users: `bob`, or Ada for any other value and for no header."""
    return "bob" if x_test_user == "bob" else "ada"


def reads_all_history(user: str, scope: str) -> bool | str:
    """For Bob, the answer for the scope `text:1` is a text."""
    return user == "ada" or scope == "team:1" or (scope == "text:1" and "yes")



def may_get_token(user: Any, provider: str, index: str) -> bool | None:
    """Bob gets no token for Algolia (`False`) and for Meilisearch (nothing)."""
    if user == "bob" and provider == "meilisearch":
        return None
    return not (user == "bob" and provider == "algolia")


TOKENS = TokenConfig(
    keys={
        "typesense": "conformance-typesense-key",
        "meilisearch": {
            "key": "conformance-meili-key",
            "uid": "00000000-0000-4000-8000-000000000001",
        },
        "algolia": "conformance-algolia-key",
    },
    indexes=["books"],
    filter=lambda user: {"field": "owner", "op": "eq", "value": user},
    allowed=may_get_token,
)


class StepJobs(Jobs):
    """Runs one step of a job on each GET of the run, so the suite sees each status in order."""

    def __init__(self, session_factory: Any) -> None:
        self.session_factory = session_factory
        self.jobs: dict[str, Any] = {}

    def enqueue(self, run_id: str) -> None:
        return None

    def poll(self, run_id: str) -> None:
        with self.session_factory() as session:
            store = SqlStore(session)
            run = store.find_run(run_id)
            if run is None or run.status in ("done", "failed"):
                return
            if run.status == "queued":
                self.jobs[run_id] = start(store, registry, run, session=session)
            step(store, run, self.jobs[run_id])


def _note(ctx: RunContext) -> Note:
    note = ctx.session.get(Note, int(ctx.context["note"]))
    if note is None:
        raise LookupError(f"No note {ctx.context['note']}")
    return note


@registry.register
class NavHome(Command):
    id = "nav.home"
    title = "Go to the home page"
    section = "go-to"

    def run(self, ctx: RunContext) -> dict[str, str]:
        return {"href": "/"}


class NoteCommand(Command):
    """The settings that the commands which write notes share."""

    undoable = True
    scope = SCOPE


@registry.register
class CreateNote(NoteCommand):
    id = "note.create"
    title = "Create a note"
    arguments = {"type": "object", "properties": {"title": TITLE}, "required": ["title"]}

    def run(self, ctx: RunContext) -> dict[str, str]:
        top = ctx.session.scalar(select(func.max(Note.id))) or 0
        note = Note(id=top + 1, title=ctx.args["title"], body="", version=1)
        ctx.session.add(note)
        ctx.session.flush()
        record(note, None, snapshot(note))
        return {"id": str(note.id)}


@registry.register
class RenameNote(NoteCommand):
    id = "note.rename"
    title = "Rename the note"
    needs = ["note"]
    arguments = {"type": "object", "properties": {"title": TITLE}, "required": ["title"]}

    def run(self, ctx: RunContext) -> None:
        note = _note(ctx)
        check_version(note)
        before = snapshot(note)
        note.title = ctx.args["title"]
        note.version += 1
        ctx.session.flush()
        record(note, before, snapshot(note))


@registry.register
class DeleteNote(NoteCommand):
    id = "note.delete"
    title = "Delete the note"
    needs = ["note"]

    def allowed(self, user: Any, context: dict[str, str]) -> bool | None:
        if user == "bob" and context.get("note") == "1":
            return None
        return not (user == "bob" and context.get("note") == "3")

    def run(self, ctx: RunContext) -> None:
        note = _note(ctx)
        check_version(note)
        before = snapshot(note)
        ctx.session.delete(note)
        ctx.session.flush()
        record(note, before, None)


@registry.register
class OpenNote(Command):
    id = "note.open"
    title = "Open a note"
    arguments = {"type": "object", "properties": {"note": {"type": "string"}}, "required": ["note"]}
    steps = [{"name": "note", "title": "Choose a note", "source": "server", "preview": True}]

    def options(self, ctx: RunContext, step: str, q: str) -> list[dict[str, Any]]:
        query = select(Note).where(Note.title.ilike(f"%{q}%")).order_by(Note.id)
        return [
            {"label": n.title, "value": str(n.id), "kind": "Note", "preview": {"body": n.body}}
            for n in ctx.session.scalars(query)
        ]

    def run(self, ctx: RunContext) -> dict[str, str]:
        return {"href": f"/notes/{ctx.args['note']}"}


@registry.register
class ExportNotes(Command):
    id = "note.export"
    title = "Export the notes"

    def run(self, ctx: RunContext) -> Generator[float, None, dict[str, int]]:
        yield 0.5
        return {"count": ctx.session.scalar(select(func.count()).select_from(Note))}


@registry.register
class PurgeNotes(NoteCommand):
    id = "admin.purge"
    title = "Delete all notes"

    def allowed(self, user: Any, context: dict[str, str]) -> bool:
        return user == "ada"

    def run(self, ctx: RunContext) -> None:
        for note in ctx.session.scalars(select(Note).order_by(Note.id)).all():
            before = snapshot(note)
            ctx.session.delete(note)
            ctx.session.flush()
            record(note, before, None)


@registry.register
class NoAnswer(Command):
    """Its hook gives nothing, so no user may run it."""

    id = "policy.none"
    title = "Run a command whose hook gives nothing"

    def allowed(self, user: Any, context: dict[str, str]) -> None:
        return None

    def run(self, ctx: RunContext) -> None:
        return None


def make_app(
    url: str, search: dict[str, SearchIndex] | None = None
) -> tuple[FastAPI, Scribe]:
    """The app on the database at `url`. `sqlite://` is one database in memory.

    On Postgres, the app also has the `books` index, and the reset loads the books.
    """
    memory = url == "sqlite://"
    postgres = url.startswith(("postgres://", "postgresql://"))
    if postgres:
        url = "postgresql+psycopg://" + url.split("://", 1)[1]
        search = search or BOOKS_INDEXES
    engine = create_engine(
        url,
        **({} if postgres else {"connect_args": {"check_same_thread": False}}),
        **({"poolclass": StaticPool} if memory else {}),
    )
    metadata.create_all(engine)
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)
    jobs = StepJobs(sessions)
    scribe = Scribe(
        session_factory=sessions,
        get_user=user,
        actor=str,
        tokens=TOKENS,
        jobs=jobs,
        search=search,
        reads_all_history=reads_all_history,
    )
    app = FastAPI()

    @app.post("/scribe/test/reset", status_code=204)
    def reset() -> Response:
        """Puts the store and the log back to the start rows. Only the conformance app has it."""
        with sessions.begin() as session:
            for table in (CommandChange, CommandLog, CommandRun, Note):
                session.execute(delete(table))
            session.add_all([Note(id=i, title=t, body=b, version=1) for i, t, b in START])
            if postgres:
                load_books(session)
        jobs.jobs.clear()
        return Response(status_code=204)

    scribe.mount(app, prefix="/scribe")
    return app, scribe


DATABASE = Path(tempfile.gettempdir()) / "scribe-fastapi-conformance.sqlite3"
app, scribe = make_app(os.environ.get("SCRIBE_DATABASE_URL", f"sqlite:///{DATABASE}"))

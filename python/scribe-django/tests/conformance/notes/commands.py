"""The commands of the conformance app (docs/protocol.md), on the model `Note`."""

from __future__ import annotations

from collections.abc import Generator
from typing import Any

from django.db.models import Max

from scribe_django import Command, RunContext, TokenConfig, registry
from scribe_django._core.jobs import start, step
from scribe_django._core.service import Jobs
from scribe_django.store import DjangoStore
from scribe_django.writes import check_version, record, snapshot

from .models import Note

TITLE = {"type": "string", "minLength": 1, "maxLength": 80}
SCOPE = "notes:1"


def may_get_token(user: Any, provider: str, index: str) -> bool | None:
    """Bob gets no token for Algolia (`False`) and for Meilisearch (nothing)."""
    if user.pk == "bob" and provider == "meilisearch":
        return None
    return not (user.pk == "bob" and provider == "algolia")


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
    filter=lambda user: {"field": "owner", "op": "eq", "value": user.pk},
    allowed=may_get_token,
)


class StepJobs(Jobs):
    """Runs one step of a job on each GET of the run, so the suite sees each status in order."""

    def __init__(self) -> None:
        self.jobs: dict[str, Any] = {}

    def enqueue(self, run_id: str) -> None:
        return None

    def poll(self, run_id: str) -> None:
        from scribe_django.conf import config

        store = DjangoStore()
        run = store.find_run(run_id)
        if run is None or run.status in ("done", "failed"):
            return
        if run.status == "queued":
            self.jobs[run_id] = start(store, config().registry, run)
        step(store, run, self.jobs[run_id])


JOBS = StepJobs()


def _note(ctx: RunContext) -> Note:
    return Note.objects.get(pk=ctx.context["note"])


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
        top = Note.objects.aggregate(top=Max("id"))["top"] or 0
        note = Note.objects.create(id=top + 1, title=ctx.args["title"], body="")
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
        note.save()
        record(note, before, snapshot(note))


@registry.register
class DeleteNote(NoteCommand):
    id = "note.delete"
    title = "Delete the note"
    needs = ["note"]

    def allowed(self, user: Any, context: dict[str, str]) -> bool | None:
        if user.pk == "bob" and context.get("note") == "1":
            return None
        return not (user.pk == "bob" and context.get("note") == "3")

    def run(self, ctx: RunContext) -> None:
        note = _note(ctx)
        check_version(note)
        before = snapshot(note)
        note.delete()
        record(note, before, None)


@registry.register
class OpenNote(Command):
    id = "note.open"
    title = "Open a note"
    arguments = {"type": "object", "properties": {"note": {"type": "string"}}, "required": ["note"]}
    steps = [{"name": "note", "title": "Choose a note", "source": "server", "preview": True}]

    def options(self, ctx: RunContext, step: str, q: str) -> list[dict[str, Any]]:
        notes = Note.objects.filter(title__icontains=q).order_by("id")
        return [
            {"label": n.title, "value": str(n.id), "kind": "Note", "preview": {"body": n.body}}
            for n in notes
        ]

    def run(self, ctx: RunContext) -> dict[str, str]:
        return {"href": f"/notes/{ctx.args['note']}"}


@registry.register
class ExportNotes(Command):
    id = "note.export"
    title = "Export the notes"

    def run(self, ctx: RunContext) -> Generator[float, None, dict[str, int]]:
        yield 0.5
        return {"count": Note.objects.count()}


@registry.register
class PurgeNotes(NoteCommand):
    id = "admin.purge"
    title = "Delete all notes"

    def allowed(self, user: Any, context: dict[str, str]) -> bool:
        return user.pk == "ada"

    def run(self, ctx: RunContext) -> None:
        for note in Note.objects.order_by("id"):
            before = snapshot(note)
            note.delete()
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

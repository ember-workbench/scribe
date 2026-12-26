"""The Django hooks of the indexers: signals, a queryset source and the reindex command."""

from io import StringIO

import pytest
from django.core.management import call_command

from scribe_django._core.indexers import Indexer
from scribe_django.indexing import QuerySetSource, connect
from tests.conformance.notes.models import Note


class MemoryEngine:
    name = "memory"

    def __init__(self):
        self.calls = []

    def upsert(self, docs):
        self.calls.append(("upsert", docs))

    def delete(self, ids):
        self.calls.append(("delete", ids))


def note_doc(note):
    return {"id": str(note.pk), "title": note.title}


@pytest.mark.django_db
def test_signals_send_each_write_after_the_commit(django_capture_on_commit_callbacks):
    engine = MemoryEngine()
    disconnect = connect(Indexer(engine, map=note_doc), Note)
    try:
        with django_capture_on_commit_callbacks(execute=True):
            note = Note.objects.create(id=9, title="Nine", body="", version=1)
            assert engine.calls == []
        with django_capture_on_commit_callbacks(execute=True):
            note.delete()
    finally:
        disconnect()
    assert engine.calls == [("upsert", [{"id": "9", "title": "Nine"}]), ("delete", ["9"])]


@pytest.mark.django_db
def test_the_reindex_command_sends_all_records_in_batches(api, settings):
    engine = MemoryEngine()
    indexer = Indexer(engine, map=note_doc, batch_size=2,
                      source=lambda: QuerySetSource(Note.objects.all()))
    settings.SCRIBE = {**settings.SCRIBE, "INDEXERS": {"notes": indexer}}
    out = StringIO()
    call_command("scribe_reindex", "notes", stdout=out)
    assert [len(docs) for _, docs in engine.calls] == [2, 1]
    assert out.getvalue().splitlines()[-1] == "notes: 3 records"


@pytest.mark.django_db
def test_a_reindex_is_the_job_of_a_command(api):
    from scribe_django._core.commands import Command, Registry
    from scribe_django._core.jobs import start, step
    from scribe_django._core.log import Run
    from scribe_django.store import DjangoStore

    engine = MemoryEngine()
    indexer = Indexer(engine, map=note_doc, batch_size=2,
                      source=lambda: QuerySetSource(Note.objects.all()))
    registry = Registry()

    @registry.register
    class ReindexNotes(Command):
        id = "notes.reindex"
        title = "Reindex the notes"

        def run(self, ctx):
            return (yield from indexer.reindex())

    store = DjangoStore()
    run = Run(id="r1", command="notes.reindex", arguments={}, context={}, actor="ada",
              status="queued")
    store.save_run(run)
    assert registry.get("notes.reindex").is_job
    job = start(store, registry, run)
    progress = []
    while step(store, run, job):
        progress.append(run.progress)
    assert progress == [2 / 3, 1.0]
    assert (run.status, run.result) == ("done", {"count": 3})

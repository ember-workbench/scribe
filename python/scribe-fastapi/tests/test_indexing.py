"""The SQLAlchemy hooks of the indexers, the select source and the reindex function."""

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from scribe_fastapi import Indexer
from scribe_fastapi.indexing import SelectSource, reindex, watch
from tests.conformance.app import Base, Note


class MemoryEngine:
    name = "memory"

    def __init__(self):
        self.calls = []

    def upsert(self, docs):
        self.calls.append(("upsert", docs))

    def delete(self, ids):
        self.calls.append(("delete", ids))


def sessions():
    engine = create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    )
    Base.metadata.create_all(engine)
    return sessionmaker(engine)


def note_doc(note):
    return {"id": str(note.id), "title": note.title}


def test_watch_sends_the_writes_of_a_commit_and_not_of_a_rollback():
    factory = sessions()
    engine = MemoryEngine()
    watch(Indexer(engine, map=note_doc), Note, factory)
    with factory() as session:
        session.add(Note(id=1, title="One"))
        session.flush()
        session.rollback()
        session.add(Note(id=2, title="Two"))
        session.commit()
        assert engine.calls == [("upsert", [{"id": "2", "title": "Two"}])]
        note = session.get(Note, 2)
        note.title = "Deux"
        session.commit()
        session.delete(session.get(Note, 2))
        session.commit()
    assert engine.calls[1:] == [("upsert", [{"id": "2", "title": "Deux"}]), ("delete", ["2"])]


def test_reindex_sends_all_rows_of_a_select_in_batches():
    factory = sessions()
    with factory.begin() as session:
        session.add_all([Note(id=i, title=str(i)) for i in (1, 2, 3)])
    engine = MemoryEngine()
    indexer = Indexer(engine, map=note_doc, batch_size=2)
    result = reindex(indexer, SelectSource(factory, select(Note).order_by(Note.id)))
    assert result == {"count": 3}
    assert [[d["id"] for d in docs] for _, docs in engine.calls] == [["1", "2"], ["3"]]

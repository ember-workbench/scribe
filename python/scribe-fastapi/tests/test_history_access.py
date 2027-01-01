"""Who reads which rows of the log (ADR 0019): the history, an undo and the `stale` error."""

import pytest
from fastapi import Body

from scribe_fastapi import Write
from scribe_fastapi.writes import check_version, record, snapshot
from tests.conformance.app import Note, user

GROUP = {"X-Command-Group": "00000000-0000-4000-8000-000000000002"}
HIDDEN = {"actor": None, "seq": None, "version": 2}


@pytest.fixture
def no_hook(api):
    api.scribe.config.reads_all_history = None


def actors(entries):
    return [entry["attributes"]["actor"]["id"] for entry in entries]


def test_with_no_hook_each_user_reads_and_undoes_only_the_own_entries(api, no_hook):
    api.run("note.rename", {"title": "A2"}, {"note": "1"})
    api.run("note.rename", {"title": "B2"}, {"note": "2"}, user="bob")
    [ada], [bob] = api.history(), api.history("bob")
    assert actors([ada, bob]) == ["ada", "bob"]
    refused = api.undo(ada["id"], user="bob")
    assert (refused.status_code, refused.json()["errors"][0]["code"]) == (403, "forbidden")
    assert api.titles() == ["A2", "B2", "Gamma"]
    assert api.undo(bob["id"], user="bob").status_code == 201


@pytest.mark.parametrize("nobody", [None, "None", ""])
def test_a_request_with_no_user_reads_and_undoes_nothing(api, no_hook, nobody):
    api.client.app.dependency_overrides[user] = lambda: nobody
    api.run("note.rename", {"title": "A2"}, {"note": "1"})
    assert api.history() == []
    assert api.undo("notes:1/1").status_code == 403


def test_the_hook_gets_the_user_and_the_scope(api):
    calls = []

    def hook(user, scope):
        calls.append((user, scope))
        return True

    api.scribe.config.reads_all_history = hook
    api.run("note.rename", {"title": "A2"}, {"note": "1"}, **GROUP)
    api.run(
        "note.rename",
        {"title": "B2"},
        {"note": "2"},
        **{"X-Command": "note.rename; scope=team:1"},
        **GROUP,
    )
    [entry] = api.history("bob")
    assert len(entry["attributes"]["changes"]) == 2
    assert calls == [("bob", "notes:1"), ("bob", "team:1")]


def test_the_stale_error_of_a_host_route_names_the_writer_only_to_a_user_that_may_read_the_write(
    api, no_hook
):
    @api.client.app.patch("/notes/{id}")
    def rename(id: int, title: str = Body(embed=True), write: Write = api.scribe.write):
        note = write.session.get(Note, id)
        check_version(note)
        before = snapshot(note)
        note.title = title
        note.version += 1
        write.session.flush()
        record(note, before, snapshot(note))
        return {}

    def meta():
        headers = {"X-Command": "note.rename; scope=notes:1", "If-Match": "1"}
        response = api.client.patch("/notes/1", json={"title": "A2"}, headers=headers)
        assert response.status_code == 409
        return response.json()["errors"][0]["meta"]

    api.run("note.rename", {"title": "B2"}, {"note": "1"}, user="bob")
    assert meta() == HIDDEN
    api.scribe.config.reads_all_history = lambda user, scope: (user, scope) == ("ada", "notes:1")
    assert meta() == {"actor": {"id": "bob"}, "seq": 1, "version": 2}

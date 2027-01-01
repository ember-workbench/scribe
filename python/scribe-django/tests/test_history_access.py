"""Who reads which rows of the log (ADR 0019): the history, an undo and the `stale` error."""

import json

import pytest

GROUP = {"HTTP_X_COMMAND_GROUP": "00000000-0000-4000-8000-000000000002"}
HIDDEN = {"actor": None, "seq": None, "version": 2}


@pytest.fixture
def no_hook(settings):
    settings.SCRIBE = {k: v for k, v in settings.SCRIBE.items() if k != "READS_ALL_HISTORY"}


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


def test_a_request_with_no_user_reads_and_undoes_nothing(api, monkeypatch):
    from tests.conformance.notes import users

    nobody = users.TestUser(pk="guest", is_authenticated=False)
    monkeypatch.setattr(users, "TestUser", lambda name: nobody)
    api.run("note.rename", {"title": "A2"}, {"note": "1"})
    assert api.titles() == ["A2", "Beta", "Gamma"]
    assert api.history() == []
    assert api.undo("notes:1/1").status_code == 403


def test_the_setting_can_be_a_dotted_path_and_the_hook_gets_the_user_and_the_scope(
    api, settings, monkeypatch
):
    from tests.conformance.notes import users

    calls = []

    def hook(user, scope):
        calls.append((user.pk, scope))
        return True

    monkeypatch.setattr(users, "reads_all_history", hook)
    assert isinstance(settings.SCRIBE["READS_ALL_HISTORY"], str)
    api.run("note.rename", {"title": "A2"}, {"note": "1"}, **GROUP)
    api.run(
        "note.rename",
        {"title": "B2"},
        {"note": "2"},
        HTTP_X_COMMAND="note.rename; scope=team:1",
        **GROUP,
    )
    [entry] = api.history("bob")
    assert len(entry["attributes"]["changes"]) == 2
    assert calls == [("bob", "notes:1"), ("bob", "team:1")]


def test_the_hook_does_not_run_before_the_check_of_the_scope(api, settings):
    calls = []
    settings.SCRIBE = {**settings.SCRIBE, "READS_ALL_HISTORY": lambda *args: calls.append(args)}
    assert api.get("/history-entries", user="bob").status_code == 422
    assert calls == []


@pytest.mark.urls("tests.host_urls")
@pytest.mark.parametrize("path, own", [("/notes/1", "ada"), ("/drf/notes/1", "carol")])
def test_the_stale_error_of_a_host_view_names_the_writer_only_to_a_user_that_may_read_the_write(
    api, no_hook, settings, path, own
):
    def patch(**headers):
        return api.client.patch(
            path,
            json.dumps({"title": "A2"}),
            content_type="application/json",
            HTTP_X_COMMAND="note.rename; scope=notes:1",
            **headers,
        )

    def meta():
        response = patch(HTTP_IF_MATCH="1")
        assert response.status_code == 409
        return response.json()["errors"][0]["meta"]

    api.run("note.rename", {"title": "B2"}, {"note": "1"}, user="bob")
    assert meta() == HIDDEN
    seen = []

    def hook(user, scope):
        seen.append((user.pk, scope))
        return True

    settings.SCRIBE = {**settings.SCRIBE, "READS_ALL_HISTORY": hook}
    assert meta() == {"actor": {"id": "bob"}, "seq": 1, "version": 2}
    assert seen == [(own, "notes:1")]


def test_an_entry_that_is_undone_stays_undone_when_its_group_gets_a_new_command(api):
    api.run("note.rename", {"title": "A2"}, {"note": "1"}, **GROUP)
    [entry] = api.history()
    api.undo(entry["id"])
    api.run("note.rename", {"title": "B2"}, {"note": "2"}, **GROUP)
    [entry] = api.history()
    assert entry["attributes"]["undone"] is True
    assert api.undo(entry["id"]).json()["errors"][0]["code"] == "not-writable"

import pytest
from fastapi import Body, HTTPException
from fastapi.testclient import TestClient

from scribe_fastapi import Write
from scribe_fastapi.writes import check_version, record, snapshot
from tests.conformance.app import Note, make_app

CLIENT_ID = "00000000-0000-4000-8000-000000000009"
COMMAND = {"X-Command": "note.rename; scope=notes:1"}


@pytest.fixture
def client():
    app, scribe = make_app("sqlite://")

    @app.patch("/notes/{id}")
    def rename(id: int, title: str = Body(embed=True), write: Write = scribe.write):
        note = write.session.get(Note, id)
        check_version(note)
        before = snapshot(note)
        note.title = title
        note.version += 1
        write.session.flush()
        record(note, before, snapshot(note))
        if title == "bad":
            raise HTTPException(422)
        return {"title": note.title}

    with TestClient(app) as client:
        client.post("/scribe/test/reset")
        yield client


def history(client):
    return client.get("/scribe/history-entries?filter[scope]=notes:1").json()["data"]


def title(client):
    options = client.get("/scribe/commands/note.open/options?filter[step]=note&filter[q]=")
    return options.json()["data"][0]["attributes"]["label"]


def test_a_wrapped_write_is_logged(client):
    response = client.patch("/notes/1", json={"title": "A2"}, headers=COMMAND)
    assert response.status_code == 200
    [entry] = history(client)
    assert entry["attributes"]["seq"] == int(response.headers["X-Command-Seq"])
    assert entry["attributes"]["actor"] == {"id": "ada"}
    assert entry["attributes"]["changes"][0]["after"] == {"title": "A2"}
    assert title(client) == "A2"


def test_a_write_without_x_command_is_not_logged(client):
    response = client.patch("/notes/1", json={"title": "A2"})
    assert response.status_code == 200
    assert "X-Command-Seq" not in response.headers
    assert history(client) == []
    assert title(client) == "A2"


def test_a_retry_applies_nothing(client):
    headers = {**COMMAND, "X-Command-Client-Id": CLIENT_ID}
    first = client.patch("/notes/1", json={"title": "A2"}, headers=headers)
    retry = client.patch("/notes/1", json={"title": "A3"}, headers=headers)
    assert retry.status_code == 200
    assert retry.headers["X-Command-Seq"] == first.headers["X-Command-Seq"]
    assert retry.json() == {"meta": {"seq": 1, "retry": True}}
    assert title(client) == "A2"


def test_if_match_gives_409(client):
    response = client.patch(
        "/notes/1", json={"title": "A2"}, headers={**COMMAND, "If-Match": '"7"'}
    )
    assert response.status_code == 409
    assert response.json()["errors"][0]["meta"] == {"actor": None, "seq": None, "version": 1}


def test_a_bad_header_gives_400(client):
    response = client.patch("/notes/1", json={"title": "A2"}, headers={"X-Command": "Bad Id"})
    assert response.status_code == 400
    assert response.json()["errors"][0]["code"] == "bad-header"


def test_an_error_rolls_back(client):
    response = client.patch("/notes/1", json={"title": "bad"}, headers=COMMAND)
    assert response.status_code == 422
    assert title(client) == "Alpha"
    assert history(client) == []

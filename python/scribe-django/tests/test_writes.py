import json

import pytest

from scribe_django.permissions import permissions
from tests.conformance.notes.models import Note

pytestmark = pytest.mark.urls("tests.host_urls")
CLIENT_ID = "00000000-0000-4000-8000-000000000009"


def patch(client, path, title, **headers):
    return client.patch(
        path,
        json.dumps({"title": title}),
        content_type="application/json",
        headers={"X-Test-User": "ada"},
        **headers,
    )


@pytest.fixture(params=["/notes/1", "/drf/notes/1"])
def path(request, api):
    return request.param


def test_a_wrapped_write_is_logged(api, path):
    response = patch(api.client, path, "A2", HTTP_X_COMMAND="note.rename; scope=notes:1")
    assert response.status_code == 200
    [entry] = api.history()
    assert entry["attributes"]["seq"] == int(response["X-Command-Seq"])
    assert entry["attributes"]["command"] == "note.rename"
    assert entry["attributes"]["changes"][0]["after"] == {"title": "A2"}
    assert entry["attributes"]["actor"]["id"] == ("carol" if "drf" in path else "ada")


def test_a_write_without_x_command_is_not_logged(api, path):
    assert patch(api.client, path, "A2").status_code == 200
    assert api.history() == []


def test_a_retry_applies_nothing(api, path):
    headers = {
        "HTTP_X_COMMAND": "note.rename; scope=notes:1",
        "HTTP_X_COMMAND_CLIENT_ID": CLIENT_ID,
    }
    first = patch(api.client, path, "A2", **headers)
    retry = patch(api.client, path, "A3", **headers)
    assert retry.status_code == 200
    assert retry["X-Command-Seq"] == first["X-Command-Seq"]
    assert Note.objects.get(pk=1).title == "A2"


def test_if_match_gives_409(api, path):
    response = patch(
        api.client, path, "A2", HTTP_X_COMMAND="note.rename; scope=notes:1", HTTP_IF_MATCH='"7"'
    )
    assert response.status_code == 409
    assert response.json()["errors"][0]["meta"]["version"] == 1


def test_a_bad_header_gives_400(api, path):
    response = patch(api.client, path, "A2", HTTP_X_COMMAND="Bad Id")
    assert response.status_code == 400


def test_an_error_response_rolls_back(api):
    response = patch(api.client, "/notes/1", "bad", HTTP_X_COMMAND="note.rename; scope=notes:1")
    assert response.status_code == 422
    assert Note.objects.get(pk=1).title == "Alpha"
    assert api.history() == []


def test_a_write_that_records_nothing_has_no_seq(api):
    response = api.client.post("/plain", HTTP_X_COMMAND="nav.home")
    assert response.status_code == 200
    assert "X-Command-Seq" not in response


class User:
    def __init__(self, perms):
        self.perms = perms

    def has_perms(self, perms):
        return set(perms) <= self.perms


def test_the_django_permissions_adapter():
    allowed = permissions("notes.delete_note")
    assert allowed(User({"notes.delete_note"}), {})
    assert not allowed(User(set()), {})
    assert not allowed(None, {})


def test_an_error_of_scribe_in_a_wrapped_view_rolls_back_and_gives_its_status(api, rf, settings):
    from scribe_django._core.protocol import forbidden
    from scribe_django.writes import logged_write

    @logged_write
    def view(request):
        Note.objects.filter(pk=1).update(title="lost")
        raise forbidden()

    request = rf.patch("/", headers={"X-Command": "note.rename; scope=notes:1"})
    request.user = None
    settings.SCRIBE = {**settings.SCRIBE, "ACTOR": lambda user: "ada"}
    response = view(request)
    assert (response.status_code, json.loads(response.content)["errors"][0]["code"]) == (
        403,
        "forbidden",
    )
    assert Note.objects.get(pk=1).title == "Alpha"

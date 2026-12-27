import json
import os

import pytest

MEDIA = "application/vnd.api+json"


class Api:
    """A JSON:API client on the Django test client."""

    def __init__(self, client):
        self.client = client

    def get(self, path, user="ada"):
        return self.client.get(f"/scribe{path}", headers={"X-Test-User": user})

    def post(self, path, body=None, user="ada", **headers):
        return self.client.post(
            f"/scribe{path}",
            data=json.dumps(body) if body is not None else "",
            content_type=MEDIA,
            headers={"X-Test-User": user},
            **headers,
        )

    def run(self, command, args=None, context=None, user="ada", **headers):
        attributes = {"command": command, "arguments": args or {}}
        if context is not None:
            attributes["context"] = context
        body = {"data": {"type": "command-runs", "attributes": attributes}}
        return self.post("/command-runs", body, user=user, **headers)

    def history(self, user="ada", scope="notes:1"):
        return self.get(f"/history-entries?filter[scope]={scope}", user).json()["data"]

    def titles(self):
        response = self.get("/commands/note.open/options?filter[step]=note&page[size]=100")
        return [item["attributes"]["label"] for item in response.json()["data"]]

    def undo(self, entry, redo=False, user="ada"):
        kind = "redos" if redo else "undos"
        body = {"data": {"type": kind, "attributes": {"entry": entry}}}
        return self.post(f"/{kind}", body, user=user)


@pytest.fixture
def api(client, db):
    api = Api(client)
    assert api.post("/test/reset").status_code == 204
    return api


# The tests that need Postgres are collected only when SCRIBE_DJANGO_PG_URL is set, so the
# default run stays fast and has no skipped tests.
if not os.environ.get("SCRIBE_DJANGO_PG_URL"):
    collect_ignore_glob = ["core/test_search_postgres.py"]

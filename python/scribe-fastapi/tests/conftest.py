import pytest
from fastapi.testclient import TestClient

from tests.conformance.app import make_app

MEDIA = "application/vnd.api+json"


class Api:
    """A JSON:API client on the FastAPI test client."""

    def __init__(self, client, scribe=None):
        self.client = client
        self.scribe = scribe

    def get(self, path, user="ada"):
        return self.client.get(f"/scribe{path}", headers={"X-Test-User": user})

    def post(self, path, body=None, user="ada", **headers):
        return self.client.post(
            f"/scribe{path}",
            json=body,
            headers={"X-Test-User": user, "Content-Type": MEDIA, **headers},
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
def api():
    app, scribe = make_app("sqlite://")
    with TestClient(app) as client:
        api = Api(client, scribe)
        assert api.post("/test/reset").status_code == 204
        yield api

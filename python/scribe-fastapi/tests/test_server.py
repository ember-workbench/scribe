ALL = ["admin.purge", "nav.home", "note.create", "note.delete", "note.export", "note.open",
       "note.rename"]
GROUP = "00000000-0000-4000-8000-000000000002"


def ids(response):
    return sorted(item["id"] for item in response.json()["data"])


def test_catalog(api):
    response = api.get("/commands?filter[context]=note")
    assert response.headers["content-type"].startswith("application/vnd.api+json")
    assert ids(response) == ALL
    assert "admin.purge" not in ids(api.get("/commands", user="bob"))
    assert "note.rename" not in ids(api.get("/commands?filter[context]="))


def test_options_in_pages(api):
    first = api.get("/commands/note.open/options?filter[step]=note&page[size]=2").json()
    assert [o["attributes"]["label"] for o in first["data"]] == ["Alpha", "Beta"]
    second = api.client.get(first["links"]["next"]).json()
    assert [o["attributes"]["value"] for o in second["data"]] == ["3"]
    assert second["links"]["next"] is None
    assert api.get("/commands/nope/options?filter[step]=x").status_code == 404


def test_run_checks_in_order(api):
    assert api.run("nope").status_code == 404
    assert api.run("admin.purge", user="bob").status_code == 403
    no_context = api.run("note.rename", {"title": "X"})
    assert no_context.json()["errors"][0]["source"] == {"pointer": "/data/attributes/context"}
    bad = api.run("note.create", {"title": ""}).json()["errors"][0]
    assert bad["source"]["pointer"] == "/data/attributes/arguments/title"
    header = api.run("note.create", {"title": "X"}, **{"X-Command-Group": "x"})
    assert header.status_code == 400
    assert header.json()["errors"][0]["source"] == {"header": "X-Command-Group"}


def test_a_logged_write(api):
    response = api.run("note.create", {"title": "Delta"})
    assert response.status_code == 201
    assert response.json()["data"]["attributes"]["result"] == {"id": "4"}
    [entry] = api.history()
    assert entry["attributes"]["seq"] == int(response.headers["X-Command-Seq"])
    assert entry["attributes"]["changes"][0]["after"]["title"] == "Delta"
    assert entry["attributes"]["changes"][0]["model"] == "note"


def test_stale_if_match(api):
    first = api.run("note.rename", {"title": "A2"}, {"note": "1"}, **{"If-Match": "1"})
    second = api.run("note.rename", {"title": "A3"}, {"note": "1"}, user="bob",
                     **{"If-Match": 'W/"1"'})
    assert second.status_code == 409
    meta = second.json()["errors"][0]["meta"]
    assert meta == {"actor": {"id": "ada"}, "seq": int(first.headers["X-Command-Seq"]),
                    "version": 2}


def test_a_failed_command_rolls_back(api, monkeypatch):
    from scribe_fastapi import registry
    from scribe_fastapi.writes import record, snapshot
    from tests.conformance.app import Note

    def broken(self, ctx):
        note = Note(id=9, title="x", body="", version=1)
        ctx.session.add(note)
        ctx.session.flush()
        record(note, None, snapshot(note))
        raise RuntimeError("boom")

    monkeypatch.setattr(registry.commands["nav.home"], "run", broken)
    response = api.run("nav.home")
    assert response.status_code == 500
    assert response.json()["errors"][0]["code"] == "command-failed"
    assert api.titles() == ["Alpha", "Beta", "Gamma"]
    assert api.history() == []


def test_retry(api):
    headers = {"X-Command-Client-Id": "00000000-0000-4000-8000-000000000001"}
    first = api.run("note.create", {"title": "Once"}, **headers)
    retry = api.run("note.create", {"title": "Once"}, **headers)
    assert retry.status_code == 200
    assert retry.json()["data"]["id"] == first.json()["data"]["id"]
    assert retry.headers["X-Command-Seq"] == first.headers["X-Command-Seq"]
    assert api.titles().count("Once") == 1


def test_undo_and_redo_of_a_group(api):
    api.run("note.rename", {"title": "A2"}, {"note": "1"}, **{"X-Command-Group": GROUP})
    api.run("note.delete", {}, {"note": "2"}, **{"X-Command-Group": GROUP})
    [entry] = api.history()
    assert len(entry["attributes"]["changes"]) == 2
    assert api.undo(entry["id"]).json()["data"]["attributes"]["undone"] is True
    assert api.titles() == ["Alpha", "Beta", "Gamma"]
    assert api.undo(entry["id"]).status_code == 409
    assert api.undo(entry["id"], redo=True).status_code == 201
    assert api.titles() == ["A2", "Gamma"]


def test_undo_refused_when_stale(api):
    api.run("note.rename", {"title": "A2"}, {"note": "1"})
    [old] = api.history()
    api.run("note.rename", {"title": "A3"}, {"note": "1"}, user="bob")
    response = api.undo(old["id"])
    assert response.status_code == 409
    assert response.json()["errors"][0]["meta"]["actor"] == {"id": "bob"}


def test_bob_cannot_undo_a_purge(api):
    api.run("admin.purge")
    [entry] = api.history()
    assert api.undo(entry["id"], user="bob").status_code == 403


def test_history_pages(api):
    for title in ["N1", "N2", "N3"]:
        api.run("note.create", {"title": title})
    first = api.get("/history-entries?filter[scope]=notes:1&page[size]=2").json()
    assert [e["attributes"]["seq"] for e in first["data"]] == [3, 2]
    second = api.client.get(first["links"]["next"]).json()
    assert [e["attributes"]["seq"] for e in second["data"]] == [1]
    assert api.get("/history-entries").status_code == 422


def test_a_job(api):
    start = api.run("note.export")
    assert start.status_code == 202
    run = start.json()["data"]["id"]
    poll = api.get(f"/command-runs/{run}").json()["data"]["attributes"]
    assert (poll["status"], poll["progress"]) == ("running", 0.5)
    poll = api.get(f"/command-runs/{run}").json()["data"]["attributes"]
    assert (poll["status"], poll["result"]) == ("done", {"count": 3})
    assert api.get("/command-runs/nope").status_code == 404


def test_tokens(api):
    body = {"data": {"type": "search-tokens", "attributes": {"provider": "typesense",
                                                             "index": "books"}}}
    response = api.post("/search-tokens", body)
    assert response.status_code == 201
    assert response.json()["data"]["id"] == "typesense:books:ada"
    body["data"]["attributes"]["provider"] = "algolia"
    assert api.post("/search-tokens", body, user="bob").status_code == 403
    body["data"]["attributes"]["provider"] = "pinecone"
    assert api.post("/search-tokens", body).status_code == 404


def test_a_page_of_history_reads_the_log_with_one_query_for_each_table(api):
    from sqlalchemy import event
    from sqlalchemy.engine import Engine

    for title in ("N1", "N2", "N3"):
        api.run("note.create", {"title": title})

    def queries(size):
        seen = []

        def note(conn, cursor, statement, *rest):
            seen.append(statement)

        event.listen(Engine, "before_cursor_execute", note)
        try:
            page = api.get(f"/history-entries?filter[scope]=notes:1&page[size]={size}").json()
        finally:
            event.remove(Engine, "before_cursor_execute", note)
        assert len(page["data"]) == size
        return sum("FROM scribe_command_" in statement for statement in seen)

    assert queries(3) == queries(1)


def test_a_cursor_above_the_largest_integer_gives_an_empty_page(api):
    response = api.get(f"/history-entries?filter[scope]=notes:1&page[cursor]={10**30}")
    assert (response.status_code, response.json()["data"]) == (200, [])


def test_a_run_with_no_arguments_has_an_empty_object(api):
    body = {"data": {"type": "command-runs", "attributes": {"command": "nav.home"}}}
    response = api.post("/command-runs", body)
    assert response.status_code == 201
    assert response.json()["data"]["attributes"]["arguments"] == {}

# frozen_string_literal: true

RSpec.describe "The log, undo and redo", type: :request do
  it "answers a write with 201 and its result" do
    expect(run_command("note.create", { title: "Delta" }).status).to eq(201)
    expect(json.dig("data", "attributes", "result")).to eq("id" => "4")
  end

  it "logs a write: X-Command-Seq and a history entry with the change" do
    response = run_command("note.create", { title: "Delta" })
    seq = response.headers["X-Command-Seq"]
    expect(seq).to match(/\A\d+\z/)
    entry = history.first
    expect(entry["type"]).to eq("history-entries")
    expect(entry["attributes"]).to include(
      "command" => "note.create", "seq" => seq.to_i, "undone" => false, "undoable" => true,
      "actor" => { "id" => "ada" }, "scope" => "notes:1", "group" => nil
    )
    change = entry.dig("attributes", "changes").first
    expect(change).to include("model" => "note", "objectId" => "4", "op" => "create",
                              "versionBefore" => nil, "versionAfter" => 1)
    expect(change.dig("after", "title")).to eq("Delta")
  end

  it "keeps only the changed fields of an update" do
    run_command("note.rename", { title: "A2" }, { note: "1" })
    change = history.first.dig("attributes", "changes").first
    expect(change).to include("op" => "update", "before" => { "title" => "Alpha" }, "after" => { "title" => "A2" },
                              "versionBefore" => 1, "versionAfter" => 2)
  end

  it "does not log a command that writes nothing" do
    run_command("nav.home")
    expect(last_response.headers["X-Command-Seq"]).to be_nil
    expect(history).to eq([])
  end

  it "takes the scope of X-Command over the scope of the command" do
    run_command("note.create", { title: "D" }, nil, headers: { "X-Command" => "note.create; scope=notes:2" })
    expect(history).to eq([])
    api(:get, "/history-entries?filter[scope]=notes:2")
    expect(json["data"].size).to eq(1)
  end

  it "refuses the history without a scope" do
    expect(api(:get, "/history-entries").status).to eq(422)
  end

  it "refuses a filter or a page that is not a hash, and does not fail" do
    expect(api(:get, "/history-entries?filter=x&page=y").status).to eq(422)
    expect(api(:get, "/commands?filter=x").status).to eq(200)
  end

  it "checks If-Match, and answers 409 stale with the actor, seq and version" do
    first = run_command("note.rename", { title: "Alpha 2" }, { note: "1" }, headers: { "If-Match" => "1" }, user: "bob")
    expect(first.status).to eq(201)
    seq = first.headers["X-Command-Seq"].to_i
    run_command("note.rename", { title: "Alpha 3" }, { note: "1" }, headers: { "If-Match" => 'W/"1"' })
    expect(last_response.status).to eq(409)
    expect(json["errors"].first).to include(
      "code" => "stale", "meta" => { "actor" => { "id" => "bob" }, "seq" => seq, "version" => 2 }
    )
    expect(titles("alpha")).to eq(["Alpha 2"])
  end

  it "joins commands with the same group into one history entry" do
    headers = { "X-Command-Group" => uuid(2) }
    run_command("note.rename", { title: "A2" }, { note: "1" }, headers: headers)
    run_command("note.rename", { title: "B2" }, { note: "2" }, headers: headers)
    entries = history
    expect(entries.size).to eq(1)
    expect(entries.first.dig("attributes", "group")).to eq(uuid(2))
    expect(entries.first.dig("attributes", "changes").size).to eq(2)
  end

  it "gives history newest first, in pages" do
    %w[N1 N2 N3].each { |title| run_command("note.create", { title: title }) }
    api(:get, "/history-entries?filter[scope]=notes:1&page[size]=2")
    seqs = json["data"].map { |e| e.dig("attributes", "seq") }
    expect(seqs.size).to eq(2)
    expect(seqs.first).to be > seqs.last
    cursor = Rack::Utils.parse_query(URI(json.dig("links", "next")).query)["page[cursor]"]
    api(:get, "/history-entries?filter[scope]=notes:1&page[size]=2&page[cursor]=#{cursor}")
    expect(json["data"].size).to eq(1)
    expect(json.dig("links", "next")).to be_nil
  end

  it "reads the log rows of a page with the same number of queries for each size" do
    %w[N1 N2 N3].each { |title| run_command("note.create", { title: title }) }
    queries = lambda do |size|
      count = 0
      seen = ->(*, payload) { count += 1 if payload[:sql].match?(/FROM "scribe_(log_entries|changes)"/) }
      ActiveSupport::Notifications.subscribed(seen, "sql.active_record") do
        api(:get, "/history-entries?filter[scope]=notes:1&page[size]=#{size}")
      end
      expect(json["data"].size).to eq(size)
      count
    end
    expect(queries.call(3)).to eq(queries.call(1))
  end

  it "undoes and redoes a create" do
    run_command("note.create", { title: "Delta" })
    entry = history.first["id"]
    expect(undo(entry).status).to eq(201)
    expect(json.dig("data", "attributes", "undone")).to be(true)
    expect(titles).not_to include("Delta")
    expect(undo(entry, "redos").status).to eq(201)
    expect(json.dig("data", "attributes", "undone")).to be(false)
    expect(titles).to include("Delta")
  end

  it "undoes a delete: the row comes back with its id" do
    run_command("note.delete", {}, { note: "2" })
    expect(titles).to eq(%w[Alpha Gamma])
    undo(history.first["id"])
    api(:get, "/commands/note.open/options?filter[step]=note&filter[q]=beta")
    expect(json.dig("data", 0, "attributes", "value")).to eq("2")
  end

  it "undoes and redoes an update, and checks the versions of the undo on redo" do
    run_command("note.rename", { title: "A2" }, { note: "1" })
    entry = history.first["id"]
    undo(entry)
    expect(titles("alpha")).to eq(["Alpha"])
    expect(undo(entry, "redos").status).to eq(201)
    expect(titles("a2")).to eq(["A2"])
  end

  it "refuses a redo when a record changed after the undo" do
    run_command("note.rename", { title: "A2" }, { note: "1" })
    entry = history.first["id"]
    undo(entry)
    run_command("note.rename", { title: "A3" }, { note: "1" })
    expect(undo(entry, "redos").status).to eq(409)
    expect(error_codes).to eq(["stale"])
  end

  it "undoes a group in one step" do
    headers = { "X-Command-Group" => uuid(3) }
    run_command("note.rename", { title: "A2" }, { note: "1" }, headers: headers)
    run_command("note.rename", { title: "B2" }, { note: "2" }, headers: headers)
    expect(undo(history.first["id"]).status).to eq(201)
    expect(titles).to eq(%w[Alpha Beta Gamma])
  end

  it "refuses an undo when a record changed after the entry" do
    run_command("note.rename", { title: "A2" }, { note: "1" })
    old = history.first["id"]
    run_command("note.rename", { title: "A3" }, { note: "1" }, user: "bob")
    expect(history.find { |e| e["id"] == old }.dig("attributes", "undoable")).to be(false)
    expect(undo(old).status).to eq(409)
    expect(json["errors"].first).to include("code" => "stale")
    expect(json["errors"].first.dig("meta", "actor")).to eq("id" => "bob")
    expect(titles("a3")).to eq(["A3"])
  end

  it "refuses to undo an entry twice, and to redo an entry that is not undone" do
    run_command("note.create", { title: "Delta" })
    entry = history.first["id"]
    expect(undo(entry, "redos").status).to eq(409)
    expect(error_codes).to eq(["not-writable"])
    undo(entry)
    expect(undo(entry).status).to eq(409)
    expect(error_codes).to eq(["not-writable"])
  end

  it "answers 404 for an undo of an entry that does not exist" do
    expect(undo("nope").status).to eq(404)
  end

  it "undoes a purge of all notes" do
    run_command("admin.purge")
    expect(titles).to eq([])
    undo(history.first["id"])
    expect(titles).to eq(%w[Alpha Beta Gamma])
  end

  describe "the policy hook of an undo and a redo" do
    let(:seen) { [] }
    let(:client) { { "X-Command-Client-Id" => uuid(4) } }

    # Each user reads the history of all users, so only the hook of the command refuses.
    before { allow(Scribe.config).to receive(:reads_all_history).and_return(->(_user, _scope) { true }) }

    # A user can only rename the own note: 1 is the note of Ada, 2 is the note of Bob.
    def own_notes_only
      allow(NoteCommands::RenameNote).to receive(:allowed?) do |user, context|
        seen << [user, context]
        [nil, { "ada" => "1", "bob" => "2" }[user]].include?(context["note"])
      end
    end

    it "refuses a user that may not run the command, and changes nothing" do
      run_command("admin.purge")
      entry = history.first["id"]
      expect(undo(entry, user: "bob").status).to eq(403)
      expect(error_codes).to eq(["forbidden"])
      expect(titles).to eq([])
      undo(entry)
      expect(undo(entry, "redos", user: "bob").status).to eq(403)
      expect(titles).to eq(%w[Alpha Beta Gamma])
    end

    it "checks each command of a group" do
      headers = { "X-Command-Group" => uuid(3) }
      run_command("admin.purge", headers: headers)
      run_command("note.create", { title: "Delta" }, headers: headers)
      expect(undo(uuid(3), user: "bob").status).to eq(403)
      expect(undo(uuid(3)).status).to eq(201)
    end

    it "gets the context of the run of another user" do
      own_notes_only
      run_command("note.rename", { title: "A2" }, { note: "1" }, headers: client)
      entry = history.first["id"]
      seen.clear
      expect(undo(entry, user: "bob").status).to eq(403)
      expect(seen).to eq([["bob", { "note" => "1" }]])
    end

    it "gets an empty context for an own run" do
      own_notes_only
      run_command("note.rename", { title: "A2" }, { note: "1" }, headers: client)
      entry = history.first["id"]
      seen.clear
      expect(undo(entry).status).to eq(201)
      expect(seen).to eq([["ada", {}]])
    end

    it "gets an empty context for a write of a host controller" do
      own_notes_only
      { "X-Test-User" => "ada", "X-Command" => "note.rename; scope=notes:1", **client }.each { |name, value| header name, value }
      custom_request("PATCH", "/notes/1", JSON.generate(title: "A2"))
      entry = history.first["id"]
      seen.clear
      undo(entry, user: "bob")
      expect(seen).to eq([["bob", {}]])
    end

    it "is not there for a command that is not in the configuration" do
      header "X-Test-User", "ada"
      header "X-Command", "note.local; scope=notes:1"
      custom_request("PATCH", "/notes/1", JSON.generate(title: "A2"))
      expect(undo(history.first["id"]).status).to eq(201)
    end
  end

  it "gives undoable false for an undone entry whose records are at the logged version" do
    entry = Scribe::LogEntry.create!(seq: 1, scope: "notes:1", command_id: "note.rename", entry_key: "k", undone: true)
    entry.change_rows.create!(position: 0, model: "note", record_type: "Note", record_id: "1", op: "update",
                              before: {}, after: {}, version_before: 0, version_after: 1)
    expect(history.first["attributes"]).to include("undoable" => false, "undone" => true, "actor" => nil)
  end
end

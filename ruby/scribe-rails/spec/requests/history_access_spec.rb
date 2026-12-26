# frozen_string_literal: true

# Who reads which rows of the log (ADR 0019): the history, an undo and the `stale` error.
RSpec.describe "The policy hook of the history", type: :request do
  let(:hidden) { { "actor" => nil, "seq" => nil, "version" => 2 } }

  def hook(callable) = allow(Scribe.config).to receive(:reads_all_history).and_return(callable)

  def actors(entries) = entries.map { |entry| entry.dig("attributes", "actor", "id") }

  def stale_meta = json.dig("errors", 0, "meta")

  it "gives each user only the own entries when the host has no hook" do
    hook(nil)
    run_command("note.rename", { title: "A2" }, { note: "1" })
    run_command("note.rename", { title: "B2" }, { note: "2" }, user: "bob")
    ada = history
    bob = history(user: "bob")
    expect([actors(ada), actors(bob)]).to eq([["ada"], ["bob"]])
    expect(undo(ada.first["id"], user: "bob").status).to eq(403)
    expect(error_codes).to eq(["forbidden"])
    expect(titles).to eq(%w[A2 B2 Gamma])
    expect(undo(bob.first["id"], user: "bob").status).to eq(201)
  end

  it "counts only the own rows of a user in the pages" do
    %w[ada bob ada bob bob].each { |user| run_command("note.create", { title: "Of #{user}" }, user: user) }
    api(:get, "/history-entries?filter[scope]=notes:1&page[size]=2", user: "bob")
    expect(json["data"].map { |entry| entry.dig("attributes", "seq") }).to eq([5, 4])
    cursor = Rack::Utils.parse_query(URI(json.dig("links", "next")).query)["page[cursor]"]
    api(:get, "/history-entries?filter[scope]=notes:1&page[size]=2&page[cursor]=#{cursor}", user: "bob")
    expect(json["data"].map { |entry| entry.dig("attributes", "seq") }).to eq([2])
    expect(json.dig("links", "next")).to be_nil
  end

  it "gets the user and the scope, one time for each scope of a request" do
    calls = []
    hook(lambda { |user, scope|
      calls << [user, scope]
      true
    })
    group = { "X-Command-Group" => uuid(2) }
    run_command("note.rename", { title: "A2" }, { note: "1" }, headers: group)
    run_command("note.rename", { title: "B2" }, { note: "2" },
                headers: { **group, "X-Command" => "note.rename; scope=team:1" })
    calls.clear
    expect(history(user: "bob").first.dig("attributes", "changes").size).to eq(2)
    expect(calls).to eq([%w[bob notes:1], %w[bob team:1]])
  end

  it "leaves out of an entry the changes that the user may not read" do
    group = { "X-Command-Group" => uuid(2) }
    run_command("note.rename", { title: "A2" }, { note: "1" }, headers: group)
    run_command("note.rename", { title: "B2" }, { note: "2" },
                headers: { **group, "X-Command" => "note.rename; scope=team:1" })
    entry = history(user: "bob", scope: "team:1").first["attributes"]
    expect(entry).to include("scope" => "team:1", "undoable" => false)
    expect(entry["changes"].map { |change| change["objectId"] }).to eq(["2"])
    expect(undo(uuid(2), user: "bob").status).to eq(403)
  end

  it "gives a request with no user no entry, also not one of a request with no user" do
    hook(nil)
    allow(Scribe.config).to receive(:current_user).and_return(->(_controller) {})
    run_command("note.rename", { title: "A2" }, { note: "1" })
    expect(history).to eq([])
    entry = Scribe::LogEntry.last
    expect(entry.actor_id).to be_nil
    expect(undo(entry.entry_key).status).to eq(403)
    run_command("note.rename", { title: "A3" }, { note: "1" }, headers: { "If-Match" => "1" })
    expect(stale_meta).to eq(hidden)
  end

  it "does not run before the check of filter[scope]" do
    hook(->(_user, _scope) { raise "not asked" })
    expect(api(:get, "/history-entries").status).to eq(422)
    expect(api(:get, "/history-entries?filter[scope][]=notes:1&filter[scope][]=team:1").status).to eq(422)
  end

  it "names the writer in the stale error of a run only to a user that may read the write" do
    run_command("note.rename", { title: "A2" }, { note: "1" })
    run_command("note.rename", { title: "B2" }, { note: "1" }, headers: { "If-Match" => "1" }, user: "bob")
    expect(last_response.status).to eq(409)
    expect(stale_meta).to eq(hidden)
  end

  it "names the writer in the stale error of an undo only to a user that may read the write" do
    run_command("note.rename", { title: "B2" }, { note: "1" }, user: "bob")
    entry = history(user: "bob").first["id"]
    run_command("note.rename", { title: "A2" }, { note: "1" })
    expect(undo(entry, user: "bob").status).to eq(409)
    expect(stale_meta).to eq(hidden.merge("version" => 3))
    expect(undo(entry).status).to eq(409)
    expect(stale_meta).to eq("actor" => { "id" => "ada" }, "seq" => 2, "version" => 3)
  end

  it "names the writer in the stale error of a host controller only to a user that may read the write" do
    run_command("note.rename", { title: "A2" }, { note: "1" })
    metas = %w[bob ada].map do |user|
      { "X-Test-User" => user, "X-Command" => "note.rename; scope=notes:1", "If-Match" => "1" }.each do |name, value|
        header name, value
      end
      custom_request("PATCH", "/notes/1", JSON.generate(title: "B2"))
      expect(last_response.status).to eq(409)
      stale_meta
    end
    expect(metas).to eq([hidden, { "actor" => { "id" => "ada" }, "seq" => 1, "version" => 2 }])
  end
end

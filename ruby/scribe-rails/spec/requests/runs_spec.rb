# frozen_string_literal: true

RSpec.describe "Runs", type: :request do
  it "runs a command and answers 201 with the result" do
    expect(run_command("nav.home").status).to eq(201)
    expect(json.dig("data", "type")).to eq("command-runs")
    expect(json.dig("data", "attributes")).to include("status" => "done", "result" => { "href" => "/" })
  end

  it "refuses a run of a command that does not exist" do
    expect(run_command("nope.nope").status).to eq(404)
    expect(error_codes).to eq(["not-found"])
  end

  it "refuses a run that the policy refuses" do
    expect(run_command("admin.purge", {}, nil, user: "bob").status).to eq(403)
    expect(error_codes).to eq(["forbidden"])
    expect(titles.size).to eq(3)
  end

  it "refuses a body of the wrong shape, and does not fail" do
    expect(api(:post, "/command-runs", body: { data: "x" }).status).to eq(404)
    api(:post, "/command-runs", body: { data: { attributes: { command: "note.rename", context: ["1"] } } })
    expect(last_response.status).to eq(422)
    expect(api(:post, "/undos", body: { data: [] }).status).to eq(404)
  end

  it "refuses a run without the context that the command needs" do
    expect(run_command("note.rename", { title: "X" }).status).to eq(422)
    expect(json["errors"].first).to include("code" => "invalid-arguments",
                                            "source" => { "pointer" => "/data/attributes/context" })
  end

  it "refuses arguments that do not match the schema, and points at the field" do
    expect(run_command("note.create", {}).status).to eq(422)
    expect(json["errors"].first.dig("source", "pointer")).to eq("/data/attributes/arguments/title")
    expect(run_command("note.create", { title: "x" * 81 }).status).to eq(422)
    expect(json["errors"].first.dig("source", "pointer")).to eq("/data/attributes/arguments/title")
    expect(titles.size).to eq(3)
  end

  it "refuses a malformed header with 400" do
    run_command("note.create", { title: "X" }, nil, headers: { "X-Command-Group" => "not-a-uuid" })
    expect(last_response.status).to eq(400)
    expect(json["errors"].first).to include("code" => "bad-header", "source" => { "header" => "X-Command-Group" })
  end

  it "applies a retry with the same client id only once" do
    headers = { "X-Command-Client-Id" => uuid(1) }
    first = run_command("note.create", { title: "Once" }, nil, headers: headers)
    expect(first.status).to eq(201)
    first_id = json.dig("data", "id")
    first_seq = first.headers["X-Command-Seq"]
    retry_response = run_command("note.create", { title: "Once" }, nil, headers: headers)
    expect(retry_response.status).to eq(200)
    expect(json.dig("data", "id")).to eq(first_id)
    expect(retry_response.headers["X-Command-Seq"]).to eq(first_seq)
    expect(titles.count("Once")).to eq(1)
  end

  # Two requests with one client id at the same time: the second one does not see the reply of
  # the first, and the unique index stops it.
  it "keeps no change of a retry that runs at the same time as the first request" do
    headers = { "X-Command-Client-Id" => uuid(1) }
    run_command("note.create", { title: "Once" }, nil, headers: headers)
    allow(Scribe::Reply).to receive(:for).and_return(nil)
    expect(run_command("note.create", { title: "Once" }, nil, headers: headers).status).to eq(500)
    expect(titles.count("Once")).to eq(1)
    expect(history.size).to eq(1)
    expect(Scribe::Run.count).to eq(1)
  end

  it "does not share a retry between users" do
    headers = { "X-Command-Client-Id" => uuid(1) }
    run_command("note.create", { title: "Once" }, nil, headers: headers)
    expect(run_command("note.create", { title: "Once" }, nil, headers: headers, user: "bob").status).to eq(201)
  end

  it "runs a long command as a job that the client polls" do
    expect(run_command("note.export").status).to eq(202)
    expect(json.dig("data", "attributes", "status")).to eq("queued")
    id = json.dig("data", "id")
    api(:get, "/command-runs/#{id}")
    expect(json.dig("data", "attributes")).to include("status" => "running", "progress" => 0.5)
    api(:get, "/command-runs/#{id}")
    expect(json.dig("data", "attributes")).to include("status" => "done", "result" => { "count" => 3 })
  end

  it "answers 404 for a run that does not exist" do
    expect(api(:get, "/command-runs/nope").status).to eq(404)
    expect(error_codes).to eq(["not-found"])
  end

  it "gives a run to its user, and answers 404 to each other user" do
    run_command("note.create", { title: "Delta" })
    id = json.dig("data", "id")
    expect(api(:get, "/command-runs/#{id}").status).to eq(200)
    expect(json.dig("data", "attributes", "result")).to eq("id" => "4")
    expect(api(:get, "/command-runs/#{id}", user: "bob").status).to eq(404)
    expect(json["errors"]).to eq([{ "status" => "404", "code" => "not-found", "title" => "Run #{id} does not exist" }])
  end

  it "gives a run with no user to a request with no user" do
    allow(Scribe.config).to receive(:current_user).and_return(->(_controller) {})
    run_command("nav.home")
    id = json.dig("data", "id")
    expect(api(:get, "/command-runs/#{id}").status).to eq(200)
    allow(Scribe.config).to receive(:current_user).and_call_original
    expect(api(:get, "/command-runs/#{id}").status).to eq(404)
  end

  it "answers 404 for a run on a record that does not exist" do
    run_command("note.rename", { title: "A2" }, { note: "99" })
    expect(last_response.status).to eq(404)
    expect(history).to eq([])
  end

  # The command writes and records, then it fails.
  it "keeps no change of a run that fails" do
    allow(Scribe).to receive(:record).and_wrap_original do |record, *args|
      record.call(*args)
      raise "The command failed after the write."
    end
    run_command("note.rename", { title: "A2" }, { note: "1" })
    expect(last_response.status).to eq(500)
    expect(error_codes).to eq(["command-failed"])
    expect(titles).to eq(%w[Alpha Beta Gamma])
    expect(history).to eq([])
  end

  # The command writes and records, then it takes its work back.
  it "keeps no change and no log row of a command that raises ActiveRecord::Rollback" do
    allow(Scribe).to receive(:record).and_wrap_original do |record, *args|
      record.call(*args)
      raise ActiveRecord::Rollback
    end
    expect(run_command("note.rename", { title: "A2" }, { note: "1" }).status).to eq(201)
    expect(json.dig("data", "attributes")).to include("status" => "done", "result" => nil)
    expect(last_response.headers["X-Command-Seq"]).to be_nil
    expect(titles).to eq(%w[Alpha Beta Gamma])
    expect(history).to eq([])
  end

  it "reads a body with no arguments as an empty object" do
    api(:post, "/command-runs", body: { data: { type: "command-runs", attributes: { command: "nav.home" } } })
    expect(last_response.status).to eq(201)
    expect(json.dig("data", "attributes", "arguments")).to eq({})
  end
end

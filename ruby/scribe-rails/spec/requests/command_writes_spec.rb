# frozen_string_literal: true

# The write wrapper (ADR 0010) on a host endpoint of the dummy app: PATCH /notes/:id.
RSpec.describe "The controller concern", type: :request do
  def patch_note(id, title, headers = {})
    header "X-Test-User", "ada"
    headers.each { |name, value| header name, value }
    custom_request("PATCH", "/notes/#{id}", JSON.generate(title: title))
    last_response
  end

  it "logs a write with X-Command, and sets X-Command-Seq" do
    response = patch_note("1", "A2", "X-Command" => "note.rename; scope=notes:1")
    expect(response.status).to eq(200)
    expect(response.headers["X-Command-Seq"]).to match(/\A\d+\z/)
    expect(history.first.dig("attributes", "command")).to eq("note.rename")
  end

  it "logs nothing without X-Command" do
    expect(patch_note("1", "A2").status).to eq(200)
    expect(last_response.headers["X-Command-Seq"]).to be_nil
    expect(history).to eq([])
  end

  it "refuses a malformed header with 400, and writes nothing" do
    expect(patch_note("1", "A2", "X-Command" => "Bad id").status).to eq(400)
    expect(titles("alpha")).to eq(["Alpha"])
  end

  it "answers 409 stale for an old If-Match, and writes nothing" do
    patch_note("1", "A2", "X-Command" => "note.rename; scope=notes:1")
    expect(patch_note("1", "A3", "X-Command" => "note.rename; scope=notes:1", "If-Match" => "1").status).to eq(409)
    expect(JSON.parse(last_response.body)["errors"].first["code"]).to eq("stale")
    expect(titles("a2")).to eq(["A2"])
  end

  it "rolls back the write and the log when the action fails" do
    expect(patch_note("1", "", "X-Command" => "note.rename; scope=notes:1").status).to eq(422)
    expect(titles("alpha")).to eq(["Alpha"])
    expect(history).to eq([])
  end

  # The action writes and records, then it takes its work back.
  it "keeps no change and no log row of an action that raises ActiveRecord::Rollback" do
    allow(Scribe).to receive(:record).and_wrap_original do |record, *args|
      record.call(*args)
      raise ActiveRecord::Rollback
    end
    response = patch_note("1", "A2", "X-Command" => "note.rename; scope=notes:1")
    expect(response.headers["X-Command-Seq"]).to be_nil
    expect(titles).to eq(%w[Alpha Beta Gamma])
    expect(history).to eq([])
  end

  # The action writes, and then it answers 422. The host has a transaction around the action.
  it "keeps no change and no log row of a 422 answer in a transaction of the host" do
    allow_any_instance_of(NotesController).to receive(:render).and_wrap_original do |render, options|
      render.call(options.merge(status: 422))
    end
    ActiveRecord::Base.transaction { patch_note("1", "A2", "X-Command" => "note.rename; scope=notes:1") }
    expect(last_response.status).to eq(422)
    expect(titles).to eq(%w[Alpha Beta Gamma])
    expect(history).to eq([])
  end

  it "answers a retry with the first result" do
    headers = { "X-Command" => "note.rename; scope=notes:1", "X-Command-Client-Id" => uuid(9) }
    first = patch_note("1", "A2", headers)
    retry_response = patch_note("1", "A2", headers)
    expect(retry_response.status).to eq(200)
    expect(retry_response.body).to eq(first.body)
    expect(retry_response.headers["X-Command-Seq"]).to eq(first.headers["X-Command-Seq"])
    expect(history.size).to eq(1)
  end

  it "keeps no change of a retry that runs at the same time as the first request" do
    headers = { "X-Command" => "note.rename; scope=notes:1", "X-Command-Client-Id" => uuid(9) }
    patch_note("1", "A2", headers)
    allow(Scribe::Reply).to receive(:for).and_return(nil)
    expect(patch_note("1", "A3", headers).status).to eq(500)
    expect(titles("a2")).to eq(["A2"])
    expect(history.size).to eq(1)
  end
end

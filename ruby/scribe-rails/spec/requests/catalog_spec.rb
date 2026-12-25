# frozen_string_literal: true

ALL_COMMANDS = %w[admin.purge nav.home note.create note.delete note.export note.open note.rename].freeze

RSpec.describe "The catalog and the step options", type: :request do
  it "answers with the JSON:API media type" do
    expect(api(:get, "/commands").status).to eq(200)
    expect(last_response.content_type).to start_with(Api::MEDIA_TYPE)
  end

  it "lists every command for Ada, with its attributes" do
    api(:get, "/commands?filter[context]=note")
    expect(json["data"].map { |c| c["id"] }.sort).to eq(ALL_COMMANDS)
    open = json["data"].find { |c| c["id"] == "note.open" }
    expect(open.dig("attributes", "steps")).to eq(
      [{ "name" => "note", "title" => "Choose a note", "source" => "server", "preview" => true }]
    )
    rename = json["data"].find { |c| c["id"] == "note.rename" }
    expect(rename["attributes"]).to include("needs" => ["note"], "undoable" => true)
    expect(rename.dig("attributes", "arguments", "required")).to eq(["title"])
  end

  it "hides a command that the policy refuses" do
    api(:get, "/commands?filter[context]=note", user: "bob")
    expect(json["data"].map { |c| c["id"] }.sort).to eq(ALL_COMMANDS - ["admin.purge"])
  end

  it "hides a command whose context the client does not have" do
    api(:get, "/commands?filter[context]=")
    ids = json["data"].map { |c| c["id"] }
    expect(ids).to include("note.create")
    expect(ids).not_to include("note.rename", "note.delete")
  end

  it "gives step options that match the typed text, with previews" do
    expect(titles("ph")).to eq(["Alpha"])
    expect(titles("A")).to eq(%w[Alpha Beta Gamma])
    api(:get, "/commands/note.open/options?filter[step]=note&filter[q]=beta")
    expect(json["data"].first).to include(
      "type" => "command-options",
      "attributes" => { "label" => "Beta", "value" => "2", "kind" => "Note", "preview" => { "body" => "two" } }
    )
  end

  it "starts at the first option for a cursor below zero" do
    api(:get, "/commands/note.open/options?filter[step]=note&page[size]=2&page[cursor]=-1")
    expect(json["data"].map { |item| item.dig("attributes", "label") }).to eq(%w[Alpha Beta])
    expect(json.dig("links", "next")).to include("page%5Bcursor%5D=2")
  end

  it "gives step options in pages, with a next link" do
    api(:get, "/commands/note.open/options?filter[step]=note&page[size]=2")
    expect(json["data"].size).to eq(2)
    cursor = Rack::Utils.parse_query(URI(json.dig("links", "next")).query)["page[cursor]"]
    api(:get, "/commands/note.open/options?filter[step]=note&page[size]=2&page[cursor]=#{cursor}")
    expect(json["data"].map { |o| o.dig("attributes", "label") }).to eq(["Gamma"])
    expect(json.dig("links", "next")).to be_nil
  end

  it "refuses options of a command that does not exist" do
    expect(api(:get, "/commands/nope.nope/options?filter[step]=x").status).to eq(404)
    expect(error_codes).to eq(["not-found"])
  end

  it "refuses options of a command that the policy refuses" do
    expect(api(:get, "/commands/admin.purge/options?filter[step]=x", user: "bob").status).to eq(403)
  end
end

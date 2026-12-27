# frozen_string_literal: true

# What a policy hook says with each kind of answer (ADR 0012): of a command, a search index and the
# tokens.
RSpec.describe "The answer of a policy hook", type: :request do
  let(:index) do
    Class.new do
      def schema = { searchable: %w[title], facets: [], sortable: [], vector: nil }

      def search(_query)
        { hits: [], total: 0, totalExact: true, page: 1, perPage: 20, facets: {}, tookMs: 0 }
      end
    end.new
  end

  # Each hook of the app gives `answer`.
  def hooks_give(answer)
    hook = ->(*_arguments) { answer }
    tokens = Scribe.config.tokens
    allow(NoteCommands::CreateNote).to receive(:command_policy).and_return(hook)
    allow(Scribe.config).to receive_messages(tokens: tokens.merge(allowed: hook),
                                             search: { "books" => { index: index, allowed: hook } })
  end

  def listed?
    api(:get, "/commands")
    json.fetch("data").any? { |command| command["id"] == "note.create" }
  end

  def token
    api(:post, "/search-tokens", body: { data: { attributes: { provider: "typesense", index: "books" } } }).status
  end

  def search
    api(:post, "/search-results", body: { data: [{ attributes: { index: "books", query: { q: "" } } }] }).status
  end

  [nil, false].each do |answer|
    it "refuses with #{answer.inspect}" do
      run_command("note.create", { title: "Delta" })
      entry = history.first["id"]
      hooks_give(answer)
      expect(listed?).to be(false)
      expect(run_command("note.create", { title: "Echo" }).status).to eq(403)
      expect(undo(entry).status).to eq(403)
      expect(titles).to eq(%w[Alpha Beta Gamma Delta])
      expect([token, search]).to eq([403, 403])
    end
  end

  it "permits with true" do
    hooks_give(true)
    expect(listed?).to be(true)
    expect(run_command("note.create", { title: "Delta" }).status).to eq(201)
    expect(undo(history.first["id"]).status).to eq(201)
    expect([token, search]).to eq([201, 200])
  end

  it "permits nothing when the hook itself is false" do
    tokens = Scribe.config.tokens
    allow(NoteCommands::CreateNote).to receive(:command_policy).and_return(false)
    allow(Scribe.config).to receive_messages(tokens: tokens.merge(allowed: false),
                                             search: { "books" => { index: index, allowed: false } })
    expect(run_command("note.create", { title: "Delta" }).status).to eq(500)
    expect(titles).to eq(%w[Alpha Beta Gamma])
    expect([token, search]).to eq([500, 500])
  end

  it "permits a search and a token with a record, and a command only with true" do
    hooks_give(Note.first)
    expect(listed?).to be(false)
    expect(run_command("note.create", { title: "Delta" }).status).to eq(403)
    expect([token, search]).to eq([201, 200])
  end
end

# frozen_string_literal: true

RSpec.describe Scribe::Command do
  # A policy with the shape of a Pundit policy: `new(user, record)` and a query method.
  NotePolicy = Struct.new(:user, :record) do
    def rename? = user == "ada" && record.key?("note")
  end

  let(:command) do
    Class.new(described_class) do
      id "note.rename"
      title "Rename the note"
      section "notes"
      aliases "retitle"
      keys "Mod+R"
      needs :note
      arguments type: "object", properties: { title: { type: "string" } }, required: ["title"]
      step :note, title: "Choose a note", source: :server, preview: true
      undoable
      scope "notes:1"
    end
  end

  it "gives the attributes of the catalog, without nil values" do
    expect(command.resource).to eq(
      type: "commands",
      id: "note.rename",
      attributes: {
        title: "Rename the note",
        section: "notes",
        aliases: ["retitle"],
        keys: ["Mod+R"],
        needs: ["note"],
        arguments: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
        steps: [{ name: "note", title: "Choose a note", source: "server", preview: true }],
        undoable: true
      }
    )
  end

  it "has defaults for a command with only an id and a title" do
    plain = Class.new(described_class) do
      id "nav.home"
      title "Home"
    end
    expect(plain.resource[:attributes]).to eq(
      title: "Home", needs: [], arguments: { type: "object", properties: {} }, undoable: false
    )
    expect(plain.allowed?("bob", {})).to be(true)
    expect(plain.job?).to be(false)
  end

  it "keeps the settings of a subclass apart from its parent" do
    child = Class.new(command) { id "note.child" }
    expect(child.command_id).to eq("note.child")
    expect(command.command_id).to eq("note.rename")
    expect(child.scope_for({})).to eq("notes:1")
  end

  it "takes a plain proc as the policy hook" do
    command.allowed { |user, _context| user == "ada" }
    expect(command.allowed?("ada", {})).to be(true)
    expect(command.allowed?("bob", {})).to be(false)
  end

  it "refuses a policy hook that is not there" do
    expect { command.allowed }.to raise_error(ArgumentError, "Scribe::Command: allowed needs a block.")
    expect { command.allowed(&nil) }.to raise_error(ArgumentError)
  end

  it "takes a Pundit policy class and a query as the policy hook" do
    command.policy NotePolicy, :rename?
    expect(command.allowed?("ada", { "note" => "1" })).to be(true)
    expect(command.allowed?("ada", {})).to be(false)
    expect(command.allowed?("bob", { "note" => "1" })).to be(false)
  end

  it "takes a scope proc of the context" do
    command.scope { |context| "notes:#{context['note']}" }
    expect(command.scope_for({ "note" => "7" })).to eq("notes:7")
  end
end

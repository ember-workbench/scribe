# frozen_string_literal: true

# The command registry of the host: `config.commands` (ADR 0018).
RSpec.describe Scribe::Configuration do
  let(:config) { described_class.new }

  def command(id, title = "A command")
    Class.new(Scribe::Command) do
      id id
      title title
    end
  end

  it "gives the command classes in the order of the list" do
    home = command("nav.home")
    stub_const("HomeCommand", home)
    rename = command("note.rename")
    config.commands = ["HomeCommand", rename]
    expect(config.command_classes).to eq([home, rename])
    expect(config.find_command("note.rename")).to eq(rename)
    expect(config.find_command("nope")).to be_nil
  end

  it "refuses an id that the protocol does not allow" do
    expect { command("note-rename") }.to raise_error(ArgumentError, 'Scribe::Command: bad id "note-rename".')
  end

  it "refuses a second class with the same id" do
    stub_const("HelloCommand", command("hello"))
    stub_const("AgainCommand", command("hello"))
    config.commands = %w[HelloCommand AgainCommand]
    expect { config.command_classes }.to raise_error(
      ArgumentError, 'Scribe: AgainCommand and HelloCommand have the same id "hello".'
    )
  end

  it "refuses a class with no id or no title" do
    stub_const("NoId", Class.new(Scribe::Command) { title "No id" })
    stub_const("NoTitle", Class.new(Scribe::Command) { id "untitled" })
    config.commands = %w[NoId]
    expect { config.command_classes }.to raise_error(ArgumentError, "Scribe: NoId has no id.")
    config.commands = %w[NoTitle]
    expect { config.command_classes }.to raise_error(ArgumentError, 'Scribe: "untitled" has no title.')
  end

  # The hook is the block of the macro `allowed`. A method is not the hook.
  {
    "a method `allowed`" => proc { def allowed(_user, _context) = false },
    "a private method `allowed`" => proc { private def allowed(_user, _context) = false },
    "a method `allowed?`" => proc { def allowed?(_user, _context) = false },
    "a class method `allowed`" => proc { def self.allowed(_user, _context) = false }
  }.each do |name, body|
    it "refuses a class with #{name} and no hook" do
      parent = command("note.wipe")
      parent.class_eval(&body)
      config.commands = [Class.new(parent)]
      expect { config.command_classes }.to raise_error(
        ArgumentError, 'Scribe: "note.wipe" has a method `allowed` and no hook. Give the hook as a block: allowed { … }.'
      )
    end
  end

  it "takes a method `allowed` next to the hook, and a class method `allowed?`" do
    hooked = command("note.wipe")
    hooked.allowed { |user, _context| user == "ada" }
    hooked.class_eval { def allowed = "a text" }
    own = command("note.own")
    own.define_singleton_method(:allowed?) { |user, _context| user == "ada" }
    config.commands = [hooked, own]
    expect(config.command_classes.map { |c| c.allowed?("bob", {}) }).to eq([false, false])
  end
end

# frozen_string_literal: true

Scribe.configure do |config|
  # The test user header of docs/protocol.md. A request without it is Ada.
  config.current_user = ->(controller) { controller.request.headers["X-Test-User"].presence || "ada" }
  config.commands = %w[
    NoteCommands::NavHome NoteCommands::CreateNote NoteCommands::RenameNote NoteCommands::DeleteNote
    NoteCommands::OpenNote NoteCommands::ExportNotes NoteCommands::PurgeNotes
  ]
  config.reads_all_history = ->(user, scope) { user == "ada" || scope == "team:1" }
  config.tokens = {
    keys: {
      typesense: "conformance-typesense-key",
      meilisearch: { key: "conformance-meili-key", uid: "00000000-0000-4000-8000-000000000001" },
      algolia: "conformance-algolia-key"
    },
    indexes: ["books"],
    filter: ->(user) { { field: "owner", op: "eq", value: user } },
    allowed: ->(user, provider, _index) { !(user == "bob" && provider == "algolia") }
  }

  # The `books` index of the search suite. Only the Postgres app has it (servers.d/rails-postgres.json).
  if Conformance.postgres?
    schema = Conformance::BOOKS.fetch("schema").transform_keys(&:to_sym)
    config.search = {
      "books" => { index: Scribe::Search::PostgresIndex.new(table: "books", strategy: "hybrid", schema: schema) }
    }
  end
end

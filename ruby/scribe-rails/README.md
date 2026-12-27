# scribe-rails

Scribe for Rails: the command server, the command log with undo, the search endpoint, scoped
search keys and indexers.

Part of [Scribe](https://ember-workbench.dev/scribe/).

## Install

Add the gem, copy the log tables, and mount the engine:

```ruby
# Gemfile
gem "scribe-rails"
```

```sh
bin/rails scribe:install:migrations
bin/rails db:migrate
```

```ruby
# config/routes.rb
mount Scribe::Rails::Engine => "/scribe"
```

## Configure

```ruby
# config/initializers/scribe.rb
Scribe.configure do |config|
  # Scribe ships no auth. Give the current user of a request (ADR 0012).
  config.current_user = ->(controller) { controller.request.env["warden"]&.user }
  config.user_id = ->(user) { user&.id&.to_s }
  config.commands = %w[RenameNote ExportNotes]
  # Who reads the history of a scope (ADR 0019). Without `true`, a user reads only the own entries.
  config.reads_all_history = ->(user, scope) { ProjectPolicy.new(user, scope).manage? }

  # Scoped search keys (ADR 0002). Remove this part if you do not mint keys.
  config.tokens = {
    keys: { typesense: ENV["TYPESENSE_SEARCH_KEY"] },
    indexes: ["notes"],
    filter: ->(user) { { field: "owner", op: "eq", value: user.id.to_s } },
    allowed: ->(user, _provider, _index) { user.present? },
    ttl: 3600
  }
end
```

`keys` can have `typesense`, `meilisearch` (`{ key:, uid: }`) and `algolia`.

## Search

`POST /search-results` searches the indexes in `config.search` (ADR 0003, 0061). The
Postgres index needs the `pg_trgm` extension, and `vector` (pgvector) for a vector column.

```ruby
Scribe.configure do |config|
  config.search = {
    "books" => {
      index: Scribe::Search::PostgresIndex.new(
        table: "books",
        strategy: "hybrid", # or "fts", "vector"
        schema: { searchable: %w[title author], facets: %w[genre], sortable: %w[year], vector: "embedding" }
      ),
      allowed: ->(user) { user.present? },                              # false gives 403
      filter: ->(user) { { field: "owner", op: "eq", value: user.id.to_s } } # joined with "and"
    }
  }
end
```

The table has a text column `id`. For a faster `fts`, add a stored tsvector column and give
its name as `tsvector: "search"`:

```ruby
execute Scribe::Search::PostgresIndex.tsvector_column_sql(table: "books", fields: %w[title author])
```

## Indexers

An indexer sends the documents of a model to a search engine (ADR 0062). The engines are
`Scribe::Indexers::Typesense`, `Meilisearch`, `Algolia`, `Elasticsearch` (also OpenSearch) and
`Pinecone`. They call the REST API of the engine with `Net::HTTP`.

```ruby
Scribe.configure do |config|
  config.indexers = {
    "books" => Scribe::Indexer.new(
      engine: Scribe::Indexers::Typesense.new(url: ENV["TYPESENSE_URL"], api_key: ENV["TYPESENSE_ADMIN_KEY"], collection: "books"),
      map: ->(book) { { id: book.id, title: book.title, author: book.author } },
      batch_size: 100,
      source: -> { Book.all }
    )
  }
end

class Book < ApplicationRecord
  include Scribe::Indexed
  scribe_index "books" # an upsert after each commit of a save, a delete after a destroy
end
```

- `bin/rails scribe:reindex[books]` sends all the records again.
- `Scribe::ReindexJob.perform_later("books")` does the same in a job.
- In a job command, `indexer.reindex(Book.all) { |fraction| progress(fraction) }` shows the
  progress.
- `update_all` skips the callbacks. Run a reindex after a bulk update.
- `Pinecone` takes `embed:` (a proc of the text, that gives the vector) and `text:` (a proc of
  the document). Scribe ships no embedder.

## Commands

A command is a subclass of `Scribe::Command`. The class macros give its catalog entry. `call`
does the work and gives the result of the run.

```ruby
class RenameNote < Scribe::Command
  id "note.rename"
  title "Rename the note"
  needs :note
  arguments type: "object", properties: { title: { type: "string", maxLength: 80 } }, required: ["title"]
  undoable
  scope { |context| "notes:#{context['note']}" }
  policy NotePolicy, :update? # or: allowed { |user, context| ... }

  def call
    note = Note.find(context["note"])
    check_version!(note) # If-Match
    before = note.attributes
    note.update!(title: arguments["title"])
    record(note, before, note.attributes)
    nil
  end
end
```

- `arguments` is a JSON Schema. The server checks it with `json_schemer` before the run.
- `step :note, title: "Choose a note", source: :server, preview: true` adds a step. Give its
  options with `def options(step, q)`.
- `policy` takes a Pundit policy class. Scribe calls `NotePolicy.new(user, context).update?`, so
  the Pundit gem is not necessary.
- `job` makes a run an Active Job. The run answers 202, and the client polls it. In `call`, use
  `progress(0.5)` to show progress, and `requeue` to continue in a new job.

## The log and undo

Each logged model has an integer column `version`, not null, default 0. Include
`Scribe::Versioned` to move it up by one on each save.

Call `record(instance, before, after)` next to each write. No `before` is a create, and no
`after` is a delete. Scribe does not use Active Record callbacks for the log, because bulk
updates skip them (ADR 0010).

Undo and redo write through a `Scribe::Reverter` of the model. To use your own code, register a
reverter with the same five methods:

```ruby
Scribe.config.register_reverter("note", NoteReverter.new)
```

## Host endpoints

Writes through your own endpoints go into the log with the controller concern:

```ruby
class NotesController < ApplicationController
  include Scribe::CommandWrites
  scribe_commands only: %i[update destroy]

  def update
    note = Note.find(params[:id])
    scribe_check_version!(note)
    before = note.attributes
    note.update!(note_params)
    Scribe.record(note, before, note.attributes)
    render json: note
  end
end
```

A request with `X-Command` runs in one transaction. A 2xx answer keeps the writes and the log
row, and sets `X-Command-Seq`. Another answer rolls back all of it.

On Postgres, a statement that fails stops the whole transaction. If a command rescues a database
error and goes on, put that statement in a transaction of its own. If you do not, the request
answers 500, or it gives a 2xx answer and keeps no write:

```ruby
Tag.transaction(requires_new: true) { Tag.create!(name: name) }
```

`create_or_find_by!` does this for you.

## Tests

```sh
bundle exec rspec
```

`spec/dummy` is the conformance app of `docs/protocol.md`. `pnpm conformance` starts it on port
4101 with SQLite. It is not in the gem.

With `SCRIBE_RAILS_PG_URL` set, `pnpm conformance` also starts it on port 4111 with Postgres
and the `books` search index, and `bundle exec rspec` also runs the specs with the tag
`postgres`. The app drops all the tables of that database at boot.

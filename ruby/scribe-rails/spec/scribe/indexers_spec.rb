# frozen_string_literal: true

# The indexers on recorded answers of each engine (ADR 0062). No network: each spec gives the
# `http` transport.
RSpec.describe Scribe::Indexers do
  def fixture(name) = File.read(File.expand_path("../fixtures/indexers/#{name}", __dir__))

  # A transport that answers each request with the next recorded answer, and keeps the requests.
  def recorded(*answers)
    requests = []
    http = lambda do |method, url, headers, body|
      requests << { method: method, url: url, headers: headers, body: body }
      answers.shift || [500, ""]
    end
    [http, requests]
  end

  describe Scribe::Indexer do
    let(:calls) { [] }
    let(:engine) do
      log = calls
      Class.new do
        define_method(:upsert) { |docs| log << "upsert #{docs.map { |d| d['id'] }.join(',')}" }
        define_method(:delete) { |ids| log << "delete #{ids.join(',')}" }
      end.new
    end

    it "maps records to documents and sends them in batches" do
      indexer = described_class.new(engine: engine, batch_size: 2, map: ->(n) { { id: n, title: "B#{n}" } })
      indexer.upsert([1, 2, 3])
      indexer.delete([1, 2, 3])
      expect(calls).to eq(["upsert 1,2", "upsert 3", "delete 1,2", "delete 3"])
    end

    it "gives each document a string id and string keys" do
      docs = nil
      sink = Class.new { define_method(:upsert) { |d| docs = d } }.new
      described_class.new(engine: sink, map: ->(n) { { id: n, title: "T" } }).upsert([7])
      expect(docs).to eq([{ "id" => "7", "title" => "T" }])
    end

    it "reindexes a relation in batches and gives the progress to the block" do
      Note.insert_all((4..5).map { |id| { id: id, title: "N#{id}", body: "", version: 1 } })
      indexer = described_class.new(engine: engine, batch_size: 2, map: ->(note) { { id: note.id } })
      progress = []
      count = indexer.reindex(Note.all) { |fraction| progress << fraction }
      expect(count).to eq(5)
      expect(progress).to eq([0.4, 0.8, 1.0])
      expect(calls).to eq(["upsert 1,2", "upsert 3,4", "upsert 5"])
    end

    it "gives the progress 1 for an empty relation" do
      progress = []
      indexer = described_class.new(engine: engine, map: ->(note) { { id: note.id } })
      expect(indexer.reindex(Note.none) { |f| progress << f }).to eq(0)
      expect(progress).to eq([1.0])
    end
  end

  describe Scribe::Indexed do
    let(:calls) { [] }
    let(:model) do
      Class.new(ActiveRecord::Base) do
        self.table_name = "notes"
        def self.name = "IndexedNote"
        include Scribe::Indexed

        scribe_index "notes"
      end
    end

    around do |example|
      log = calls
      engine = Class.new do
        define_method(:upsert) { |docs| log << [:upsert, docs.map { |d| d["id"] }] }
        define_method(:delete) { |ids| log << [:delete, ids] }
      end.new
      saved = Scribe.config.indexers
      Scribe.config.indexers = { "notes" => Scribe::Indexer.new(engine: engine, map: ->(n) { { id: n.id, title: n.title } }) }
      example.run
    ensure
      Scribe.config.indexers = saved
    end

    it "upserts a record after a create or an update, and deletes it after a destroy" do
      note = model.create!(id: 9, title: "New", body: "")
      note.update!(title: "Newer")
      note.destroy!
      expect(calls).to eq([[:upsert, ["9"]], [:upsert, ["9"]], [:delete, ["9"]]])
    end

    it "sends nothing when the transaction rolls back" do
      model.transaction do
        model.create!(id: 9, title: "New", body: "")
        raise ActiveRecord::Rollback
      end
      expect(calls).to be_empty
    end
  end

  describe Scribe::Indexers::Typesense do
    let(:docs) { [{ "id" => "1", "title" => "Dune" }, { "id" => "2", "title" => "Emma" }] }

    it "imports the documents as JSONL with action upsert" do
      http, requests = recorded([200, fixture("typesense-import.jsonl")])
      described_class.new(url: "http://ts:8108/", api_key: "k", collection: "books", http: http).upsert(docs)
      expect(requests.first.values_at(:method, :url))
        .to eq(["POST", "http://ts:8108/collections/books/documents/import?action=upsert"])
      expect(requests.first[:headers]).to include("X-TYPESENSE-API-KEY" => "k")
      expect(requests.first[:body]).to eq(%({"id":"1","title":"Dune"}\n{"id":"2","title":"Emma"}))
    end

    it "raises when a line of the import fails" do
      http, = recorded([200, fixture("typesense-import-error.jsonl")])
      engine = described_class.new(url: "http://ts:8108", api_key: "k", collection: "books", http: http)
      expect { engine.upsert(docs) }.to raise_error(Scribe::Indexers::Error, /1 documents failed: Bad JSON/)
    end

    it "deletes by an id filter, and refuses an id that cannot go in the filter" do
      http, requests = recorded([200, '{"num_deleted":2}'])
      engine = described_class.new(url: "http://ts:8108", api_key: "k", collection: "books", http: http)
      engine.delete(%w[1 2])
      uri = URI(requests.first[:url])
      expect(requests.first[:method]).to eq("DELETE")
      expect(uri.path).to eq("/collections/books/documents")
      expect(URI.decode_www_form(uri.query).to_h).to eq({ "filter_by" => "id: [1, 2]", "batch_size" => "2" })
      expect { engine.delete(["a b"]) }.to raise_error(Scribe::Indexers::Error, /cannot go in a filter/)
    end

    it "raises on an HTTP error" do
      http, = recorded([401, "no"])
      engine = described_class.new(url: "http://ts:8108", api_key: "k", collection: "books", http: http)
      expect { engine.upsert(docs) }.to raise_error(Scribe::Indexers::Error, "typesense: HTTP 401 no")
    end
  end

  describe Scribe::Indexers::Meilisearch do
    it "adds or replaces the documents, and waits for the task" do
      http, requests = recorded([202, fixture("meilisearch-task-enqueued.json")],
                                [200, fixture("meilisearch-task-processing.json")],
                                [200, fixture("meilisearch-task-succeeded.json")])
      described_class.new(url: "http://meili:7700", api_key: "k", index: "books", poll: 0, http: http)
                     .upsert([{ "id" => "1", "title" => "Dune" }])
      expect(requests.map { |r| "#{r[:method]} #{r[:url]}" }).to eq(
        ["POST http://meili:7700/indexes/books/documents?primaryKey=id",
         "GET http://meili:7700/tasks/147",
         "GET http://meili:7700/tasks/147"]
      )
      expect(JSON.parse(requests.first[:body])).to eq([{ "id" => "1", "title" => "Dune" }])
      expect(requests.first[:headers]).to include("Authorization" => "Bearer k")
    end

    it "raises when the task fails" do
      http, = recorded([202, fixture("meilisearch-task-enqueued.json")], [200, fixture("meilisearch-task-failed.json")])
      engine = described_class.new(url: "http://meili:7700", api_key: "k", index: "books", poll: 0, http: http)
      expect { engine.upsert([{ "id" => "1" }]) }
        .to raise_error(Scribe::Indexers::Error, /task 147 failed: The primary key inference failed/)
    end

    it "deletes by batch" do
      http, requests = recorded([202, fixture("meilisearch-task-enqueued.json")],
                                [200, fixture("meilisearch-task-succeeded.json")])
      described_class.new(url: "http://meili:7700", api_key: "k", index: "books", poll: 0, http: http).delete(%w[1 2])
      expect(requests.first[:url]).to eq("http://meili:7700/indexes/books/documents/delete-batch")
      expect(JSON.parse(requests.first[:body])).to eq(%w[1 2])
    end
  end

  describe Scribe::Indexers::Algolia do
    it "sends a batch of addObject with the objectID, and waits for the task" do
      http, requests = recorded([200, fixture("algolia-batch.json")], [200, fixture("algolia-task-published.json")])
      described_class.new(app_id: "app", api_key: "k", index: "books", poll: 0, http: http)
                     .upsert([{ "id" => "1", "title" => "Dune" }])
      expect(requests.map { |r| "#{r[:method]} #{r[:url]}" }).to eq(
        ["POST https://app.algolia.net/1/indexes/books/batch",
         "GET https://app.algolia.net/1/indexes/books/task/1514562690001"]
      )
      expect(JSON.parse(requests.first[:body]))
        .to eq({ "requests" => [{ "action" => "addObject", "body" => { "objectID" => "1", "title" => "Dune" } }] })
      expect(requests.first[:headers]).to include("x-algolia-application-id" => "app", "x-algolia-api-key" => "k")
    end

    it "deletes each record by its objectID" do
      http, requests = recorded([200, fixture("algolia-delete.json")])
      described_class.new(app_id: "app", api_key: "k", index: "books", wait: false, http: http).delete(["a/1"])
      expect("#{requests.first[:method]} #{requests.first[:url]}").to eq("DELETE https://app.algolia.net/1/indexes/books/a%2F1")
    end
  end

  describe Scribe::Indexers::Elasticsearch do
    it "sends index actions to the bulk API as NDJSON" do
      http, requests = recorded([200, fixture("elastic-bulk.json")])
      described_class.new(url: "http://es:9200", index: "books", refresh: "wait_for",
                          headers: { "authorization" => "ApiKey x" }, http: http)
                     .upsert([{ "id" => "1", "title" => "Dune" }])
      expect(requests.first[:url]).to eq("http://es:9200/books/_bulk?refresh=wait_for")
      expect(requests.first[:body]).to eq(%({"index":{"_id":"1"}}\n{"id":"1","title":"Dune"}\n))
      expect(requests.first[:headers]).to include("content-type" => "application/x-ndjson", "authorization" => "ApiKey x")
    end

    it "raises on a failed bulk item" do
      http, = recorded([200, fixture("elastic-bulk-error.json")])
      engine = described_class.new(url: "http://es:9200", index: "books", http: http)
      expect { engine.upsert([{ "id" => "1" }]) }.to raise_error(Scribe::Indexers::Error, /failed to parse field \[year\]/)
    end

    it "deletes by id, and a missing document is not an error" do
      answer = { errors: true, items: [{ delete: { _id: "9", status: 404, result: "not_found", error: { reason: "x" } } }] }
      http, requests = recorded([200, JSON.generate(answer)])
      described_class.new(url: "http://es:9200", index: "books", http: http).delete(["9"])
      expect(requests.first[:body]).to eq(%({"delete":{"_id":"9"}}\n))
    end
  end

  describe Scribe::Indexers::Pinecone do
    it "embeds each document and upserts the vectors with plain metadata" do
      http, requests = recorded([200, fixture("pinecone-upsert.json")])
      described_class.new(host: "https://books-abc.svc.pinecone.io", api_key: "k", namespace: "books",
                          embed: ->(text) { [text.length, 1] }, text: ->(doc) { doc["title"] }, http: http)
                     .upsert([{ "id" => "1", "title" => "Dune", "year" => 1965, "nested" => { "a" => 1 } },
                              { "id" => "2", "title" => "Foundation", "tags" => %w[a b] }])
      expect(requests.first[:url]).to eq("https://books-abc.svc.pinecone.io/vectors/upsert")
      expect(requests.first[:headers]).to include("Api-Key" => "k", "X-Pinecone-Api-Version" => "2026-07")
      vectors = [{ "id" => "1", "values" => [4, 1], "metadata" => { "title" => "Dune", "year" => 1965 } },
                 { "id" => "2", "values" => [10, 1], "metadata" => { "title" => "Foundation", "tags" => %w[a b] } }]
      expect(JSON.parse(requests.first[:body])).to eq({ "namespace" => "books", "vectors" => vectors })
    end

    it "deletes vectors by id" do
      http, requests = recorded([200, "{}"])
      described_class.new(host: "https://books-abc.svc.pinecone.io", api_key: "k", embed: ->(_) { [1] },
                          text: ->(_) { "" }, http: http).delete(%w[1 2])
      expect(requests.first[:url]).to eq("https://books-abc.svc.pinecone.io/vectors/delete")
      expect(JSON.parse(requests.first[:body])).to eq({ "ids" => %w[1 2] })
    end
  end

  describe Scribe::Search::PostgresIndex do
    it "gives the SQL of a stored tsvector column with a GIN index" do
      expect(described_class.tsvector_column_sql(table: "books", fields: %w[title author])).to eq(<<~SQL.chomp)
        ALTER TABLE "books" ADD COLUMN IF NOT EXISTS "search" tsvector
          GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("title"::text, '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("author"::text, '')), 'B')) STORED;
        CREATE INDEX IF NOT EXISTS "books_search_idx" ON "books" USING gin ("search");
      SQL
      expect { described_class.tsvector_column_sql(table: "Books", fields: %w[title]) }.to raise_error(ArgumentError)
    end
  end

  describe "the reindex task" do
    it "reindexes a configured indexer through its source" do
      calls = []
      engine = Class.new { define_method(:upsert) { |docs| calls << docs.size } }.new
      saved = Scribe.config.indexers
      Scribe.config.indexers = { "notes" => Scribe::Indexer.new(engine: engine, source: -> { Note.all },
                                                                map: ->(n) { { id: n.id } }) }
      expect(Scribe::ReindexJob.perform_now("notes")).to eq(3)
      expect(calls).to eq([3])
      expect { Scribe::ReindexJob.perform_now("nope") }.to raise_error(KeyError)
    ensure
      Scribe.config.indexers = saved
    end
  end
end

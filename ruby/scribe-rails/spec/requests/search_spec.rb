# frozen_string_literal: true

# `POST /search-results` with a fake index, so the specs need no database (ADR 0061).
RSpec.describe "POST /search-results", type: :request do
  let(:fake_index) do
    Class.new do
      attr_reader :queries

      def initialize = @queries = []
      def schema = { searchable: %w[title author], facets: %w[genre], sortable: %w[year], vector: nil }

      def search(query)
        @queries << query
        raise Scribe::Search::Error.new(:unsupported, "No vector") if query["semantic"]

        { hits: [{ id: "1", document: { "id" => "1" }, score: 1.0, highlights: {} }], total: 1, totalExact: true,
          page: 1, perPage: 20, facets: {}, tookMs: 0 }
      end
    end.new
  end

  around do |example|
    saved = Scribe.config.search
    Scribe.config.search = {
      "books" => { index: fake_index },
      "private" => { index: fake_index, allowed: ->(user) { user == "ada" },
                     filter: ->(user) { { field: "owner", op: "eq", value: user } } }
    }
    example.run
  ensure
    Scribe.config.search = saved
  end

  def search(*queries, user: "ada", index: "books")
    body = { data: queries.map { |q| { type: "searches", attributes: { index: index, query: q } } } }
    api(:post, "/search-results", body: body, user: user)
  end

  def error = json.fetch("errors").first

  it "answers one search-results resource for each search, in order" do
    search({ q: "a" }, { q: "b" })
    expect(last_response.status).to eq(200)
    expect(last_response.content_type).to start_with(Api::MEDIA_TYPE)
    expect(json["data"].map { |d| [d["type"], d["id"]] }).to eq([%w[search-results 0], %w[search-results 1]])
    expect(json.dig("data", 0, "attributes", "hits", 0, "id")).to eq("1")
  end

  it "refuses an unknown index with a pointer, and runs no search" do
    body = { data: [{ type: "searches", attributes: { index: "books", query: { q: "a" } } },
                    { type: "searches", attributes: { index: "nope", query: { q: "a" } } }] }
    api(:post, "/search-results", body: body)
    expect(last_response.status).to eq(404)
    expect(error["code"]).to eq("not-found")
    expect(error.dig("source", "pointer")).to eq("/data/1/attributes/index")
    expect(fake_index.queries).to be_empty
  end

  it "refuses an empty data list" do
    api(:post, "/search-results", body: { data: [] })
    expect(last_response.status).to eq(422)
    expect(error["code"]).to eq("invalid-arguments")
  end

  {
    "a filter field" => [{ q: "", filter: { field: "colour", op: "eq", value: "red" } }, "/data/0/attributes/query/filter/field"],
    "a nested filter field" => [{ q: "", filter: { and: [{ not: { field: "colour", op: "eq", value: 1 } }] } },
                                "/data/0/attributes/query/filter/and/0/not/field"],
    "an operator" => [{ q: "", filter: { field: "year", op: "like", value: 1 } }, "/data/0/attributes/query/filter/op"],
    "an in value" => [{ q: "", filter: { field: "year", op: "in", value: 1 } }, "/data/0/attributes/query/filter/value"],
    "an operator with a list" => [{ q: "", filter: { field: "genre", op: "eq", value: ["a"] } },
                                  "/data/0/attributes/query/filter/value"],
    "an object as a value" => [{ q: "", filter: { field: "genre", op: "eq", value: { a: 1 } } },
                               "/data/0/attributes/query/filter/value"],
    "a list in a list of values" => [{ q: "", filter: { field: "genre", op: "in", value: [["a"]] } },
                                     "/data/0/attributes/query/filter/value"],
    "a value with a null character" => [{ q: "", filter: { field: "genre", op: "eq", value: "a\u0000" } },
                                        "/data/0/attributes/query/filter/value"],
    "an and that is no list" => [{ q: "", filter: { and: "x", field: "genre", op: "eq", value: "a" } },
                                 "/data/0/attributes/query/filter/and"],
    "an or that is no list" => [{ q: "", filter: { or: { field: "genre" } } }, "/data/0/attributes/query/filter/or"],
    "a sort field" => [{ q: "", sort: [{ field: "title", direction: "asc" }] }, "/data/0/attributes/query/sort/0"],
    "a sort direction" => [{ q: "", sort: [{ field: "year", direction: "up" }] }, "/data/0/attributes/query/sort/0"],
    "a facet" => [{ q: "", facets: ["year"] }, "/data/0/attributes/query/facets/0"],
    "a highlight" => [{ q: "", highlight: ["genre"] }, "/data/0/attributes/query/highlight/0"],
    "a page" => [{ q: "", page: 0 }, "/data/0/attributes/query/page"],
    "a page size" => [{ q: "", perPage: 251 }, "/data/0/attributes/query/perPage"],
    "q" => [{ q: 1 }, "/data/0/attributes/query/q"],
    "a semantic part" => [{ q: "", semantic: "x" }, "/data/0/attributes/query/semantic"],
    "a vector of text" => [{ q: "", semantic: { vector: ["a"] } }, "/data/0/attributes/query/semantic/vector"],
    "a vector string" => [{ q: "", semantic: { vector: "abc" } }, "/data/0/attributes/query/semantic/vector"],
    "a ratio" => [{ q: "", semantic: { vector: [1], ratio: "x" } }, "/data/0/attributes/query/semantic/ratio"],
    "a ratio above 1" => [{ q: "", semantic: { vector: [1], ratio: 2 } }, "/data/0/attributes/query/semantic/ratio"]
  }.each do |what, (query, pointer)|
    it "refuses #{what} that the index does not allow" do
      search(query)
      expect(last_response.status).to eq(422)
      expect(error["code"]).to eq("invalid-arguments")
      expect(error.dig("source", "pointer")).to eq(pointer)
    end
  end

  it "allows a sort on id, a filter on a facet, and highlight false" do
    search({ q: "", sort: [{ field: "id", direction: "desc" }], filter: { field: "genre", op: "in", value: ["a"] },
             highlight: false })
    expect(last_response.status).to eq(200)
  end

  it "answers 422 unsupported when the index cannot run the query" do
    search({ q: "", semantic: { vector: [1, 0] } })
    expect(last_response.status).to eq(422)
    expect(error["code"]).to eq("unsupported")
  end

  it "answers 403 when the policy of the index refuses the user" do
    search({ q: "" }, index: "private", user: "bob")
    expect(last_response.status).to eq(403)
    expect(error["code"]).to eq("forbidden")
  end

  it "joins the policy filter to the query filter with and" do
    filter = { "field" => "genre", "op" => "eq", "value" => "a" }
    search({ q: "", filter: filter }, index: "private")
    expect(fake_index.queries.last["filter"])
      .to eq({ "and" => [{ "field" => "owner", "op" => "eq", "value" => "ada" }, filter] })
    search({ q: "" }, index: "private")
    expect(fake_index.queries.last["filter"]).to eq({ "field" => "owner", "op" => "eq", "value" => "ada" })
  end

  it "answers 404 for a search that is not an object, or whose attributes are not" do
    ["x", { attributes: "index" }, { attributes: ["books"] }, nil].each do |item|
      api(:post, "/search-results", body: { data: [item] })
      expect(last_response.status).to eq(404)
    end
  end
end

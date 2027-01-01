# frozen_string_literal: true

# The SQL builder of the Postgres search (ADR 0061). These specs need no database.
RSpec.describe Scribe::Search::PostgresIndex do
  subject(:index) do
    described_class.new(
      table: "books", strategy: "hybrid",
      schema: { searchable: %w[title author], facets: %w[genre], sortable: %w[year pages], vector: "embedding" }
    )
  end

  def where(filter)
    params = Scribe::Search::Params.new
    [described_class.filter_sql(filter, params), params.values]
  end

  describe ".filter_sql" do
    it "gives each comparison with one parameter for each value" do
      expect(where({ "field" => "genre", "op" => "eq", "value" => "fantasy" })).to eq(['t."genre" = $1', ["fantasy"]])
      expect(where({ "field" => "genre", "op" => "neq", "value" => "x" })).to eq(['t."genre" IS DISTINCT FROM $1', ["x"]])
      expect(where({ "field" => "year", "op" => "gte", "value" => 1900 })).to eq(['t."year" >= $1', [1900]])
      expect(where({ "field" => "year", "op" => "lt", "value" => 1950 })).to eq(['t."year" < $1', [1950]])
    end

    it "gives lte and gt, and refuses another operator with no parameter" do
      expect(where({ "field" => "year", "op" => "lte", "value" => 5 })).to eq(['t."year" <= $1', [5]])
      expect(where({ "field" => "year", "op" => "gt", "value" => 5 })).to eq(['t."year" > $1', [5]])
      [nil, "like", "constructor", :eq].each do |op|
        params = Scribe::Search::Params.new
        expect { described_class.filter_sql({ "field" => "year", "op" => op, "value" => 5 }, params) }
          .to raise_error(Scribe::Search::Error, "No operator #{op}") { |e| expect(e.kind).to eq(:bad_query) }
        expect(params.values).to eq([])
      end
    end

    it "expands in and nin to one parameter for each value" do
      expect(where({ "field" => "genre", "op" => "in", "value" => %w[a b] })).to eq(['t."genre" IN ($1, $2)', %w[a b]])
      expect(where({ "field" => "genre", "op" => "nin", "value" => %w[a] })).to eq(['t."genre" NOT IN ($1)', %w[a]])
      expect(where({ "field" => "genre", "op" => "in", "value" => [] })).to eq(["false", []])
      expect(where({ "field" => "genre", "op" => "nin", "value" => [] })).to eq(["true", []])
    end

    it "joins and, or and not" do
      sql, values = where({ "and" => [{ "field" => "year", "op" => "gt", "value" => 1 },
                                      { "or" => [{ "field" => "genre", "op" => "eq", "value" => "a" },
                                                 { "not" => { "field" => "genre", "op" => "eq", "value" => "b" } }] }] })
      expect(sql).to eq('(t."year" > $1 AND (t."genre" = $2 OR (NOT t."genre" = $3)))')
      expect(values).to eq([1, "a", "b"])
      expect(where({ "and" => [] }).first).to eq("(true)")
      expect(where({ "or" => [] }).first).to eq("(false)")
    end

    it "matches nothing for an empty or, and each document for an empty and, also in a group" do
      expect(where({ "not" => { "or" => [] } })).to eq(["(NOT (false))", []])
      expect(where({ "not" => { "and" => [] } })).to eq(["(NOT (true))", []])
      expect(where({ "not" => { "field" => "genre", "op" => "in", "value" => [] } })).to eq(["(NOT false)", []])
      expect(where({ "or" => [{ "or" => [] }, { "or" => [] }] })).to eq(["((false) OR (false))", []])
      expect(where({ "and" => [{ "field" => "genre", "op" => "eq", "value" => "a" }, { "or" => [] }] }))
        .to eq(['(t."genre" = $1 AND (false))', ["a"]])
    end

    it "quotes the field names" do
      expect(where({ "field" => 'a"b', "op" => "eq", "value" => 1 }).first).to eq('t."a""b" = $1')
    end
  end

  describe "#hits_sql" do
    it "sorts by the fields of the query, then by id" do
      sql, = index.hits_sql({ "q" => "", "sort" => [{ "field" => "year", "direction" => "desc" },
                                                    { "field" => "pages", "direction" => "asc" }] })
      expect(sql).to include('ORDER BY t."year" DESC, t."pages" ASC, t.id')
    end

    it "orders by id with no query and no sort" do
      expect(index.hits_sql({ "q" => "" }).first).to include("ORDER BY t.id")
    end

    it "gives the page as a limit and an offset" do
      sql, values = index.hits_sql({ "q" => "", "page" => 3, "perPage" => 5 })
      expect(sql).to include("LIMIT $1 OFFSET $2")
      expect(values).to eq([5, 10])
    end

    it "uses 20 hits on page 1 by default" do
      expect(index.hits_sql({ "q" => "" }).last).to eq([20, 0])
    end

    it "leaves the vector out of the document" do
      expect(index.hits_sql({ "q" => "" }).first).to include("to_jsonb(t) - 'embedding'")
    end

    it "matches each word, the last one as a prefix, with a typo match for long words" do
      sql, values = index.hits_sql({ "q" => "The Hobbit" })
      expect(values).to include("the", "hobbit:*", "hobbit")
      expect(values).not_to include("the:*")
      expect(sql.scan("word_similarity($").size).to be >= 1
      expect(sql).to include(">= 0.6")
    end

    it "has no typo match when typo is off" do
      sql, = index.hits_sql({ "q" => "Frankenstain", "typo" => false })
      expect(sql).not_to include(">= 0.6")
    end

    it "mixes the keyword and the vector lists with RRF for a text query with a vector" do
      sql, = index.hits_sql({ "q" => "dune", "semantic" => { "vector" => [0.1, 0.2] } })
      expect(sql).to include("WITH kw AS", "vec AS", "fused AS", "60 + r")
    end

    # The placeholders are in the order of the text, so each value is at its place.
    it "gives the full statement of a hybrid query with a filter, highlights and a sort" do
      query = { "q" => "the dune", "highlight" => ["title"], "perPage" => 5, "page" => 2,
                "filter" => { "field" => "genre", "op" => "eq", "value" => "sf" },
                "sort" => [{ "field" => "year", "direction" => "desc" }],
                "semantic" => { "vector" => [1, 0], "ratio" => 0.25 } }
      sql, values = index.hits_sql(query)
      expect(sql).to include('ORDER BY t."year" DESC, t.id', 'AND t."genre" = $1', 'AS "_h_title"')
      expect(values).to eq(["sf", "simple", "the", "dune:*", "dune", "the & dune:*",
                            "StartSel=\u0002, StopSel=\u0003, HighlightAll=true", "[1.0,0.0]",
                            "the & dune:*", "the dune", 0.75, 0.25, 5, 5])
      expect(sql.scan(/\$(\d+)/).flatten.map(&:to_i).uniq.sort).to eq((1..14).to_a)
      expect(index.count_sql(query)).to eq(['SELECT count(*) AS n FROM "books" t WHERE t."genre" = $1', ["sf"]])
    end

    it "uses the stored tsvector only for a query on all its fields" do
      stored = described_class.new(table: "books", strategy: "fts", schema: { searchable: %w[title author] }, tsvector: "search")
      expect(stored.count_sql({ "q" => "dune" }).first).to include('(t."search") @@')
      expect(stored.count_sql({ "q" => "dune", "fields" => ["title"] }).first).to include("setweight(to_tsvector(")
    end

    it "gives the full statement of a keyword query with highlights" do
      sql, values = index.hits_sql({ "q" => "dune", "fields" => ["author"], "typo" => false })
      expect(sql).to eq(<<~SQL.chomp)
        SELECT to_jsonb(t) - 'embedding' AS doc, (ts_rank_cd(setweight(to_tsvector($1::regconfig, coalesce(t."author"::text, '')), 'A'), to_tsquery($1::regconfig, $5)) + 0.01 * word_similarity($6, concat_ws(' ', t."author"::text))) AS score, ts_headline($1::regconfig, coalesce(t."author"::text, ''), to_tsquery($1::regconfig, $3), $4) AS "_h_author"
          FROM "books" t WHERE ((setweight(to_tsvector($1::regconfig, coalesce(t."author"::text, '')), 'A')) @@ to_tsquery($1::regconfig, $2))
         ORDER BY (ts_rank_cd(setweight(to_tsvector($1::regconfig, coalesce(t."author"::text, '')), 'A'), to_tsquery($1::regconfig, $5)) + 0.01 * word_similarity($6, concat_ws(' ', t."author"::text))) DESC, t.id
         LIMIT $7 OFFSET $8
      SQL
      expect(values.values_at(0, 1, 2, 4, 5, 6, 7)).to eq(["simple", "dune:*", "dune:*", "dune:*", "dune", 20, 0])
    end

    it "scores by cosine distance for a vector query with no text" do
      sql, values = index.hits_sql({ "q" => "", "semantic" => { "vector" => [0.1, 0.2] } })
      expect(sql).to include("(1 - (t.\"embedding\" <=> $1::vector))")
      expect(values.first).to eq("[0.1,0.2]")
    end
  end

  describe "the strategies" do
    it "refuses a vector query on an fts index" do
      fts = described_class.new(table: "books", strategy: "fts", schema: { searchable: %w[title] })
      expect { fts.hits_sql({ "q" => "", "semantic" => { "vector" => [1] } }) }
        .to raise_error(Scribe::Search::Error) { |e| expect(e.kind).to eq(:unsupported) }
    end

    it "refuses a text query on a vector index" do
      vector = described_class.new(table: "books", strategy: "vector", schema: { searchable: [], vector: "embedding" })
      expect { vector.hits_sql({ "q" => "dune" }) }
        .to raise_error(Scribe::Search::Error) { |e| expect(e.kind).to eq(:unsupported) }
    end

    it "gives the features of each strategy" do
      expect(described_class.new(table: "b", strategy: "fts", schema: { searchable: [] }).features)
        .to eq(%w[text facets highlight typo sort filters])
      expect(index.features).to include("vector", "hybrid")
    end

    it "refuses an unknown strategy" do
      expect { described_class.new(table: "b", strategy: "bm25", schema: { searchable: [] }) }
        .to raise_error(ArgumentError)
    end
  end
end

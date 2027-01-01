# frozen_string_literal: true

# Postgres search for `POST /search-results` (ADR 0003, 0061). The SQL is a copy of the Node
# reference, `packages/server/src/search/postgres.ts`.
#
# - Full text search: https://www.postgresql.org/docs/current/textsearch-controls.html
# - ts_headline: https://www.postgresql.org/docs/current/textsearch-controls.html#TEXTSEARCH-HEADLINE
# - pg_trgm word_similarity: https://www.postgresql.org/docs/current/pgtrgm.html
# - pgvector distance operators: https://github.com/pgvector/pgvector#querying
# - Reciprocal rank fusion: https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf
require "scribe/search/query_reader"
require "scribe/search/postgres_keyword"
require "scribe/search/postgres_statements"

module Scribe
  module Search
    # A search error. `kind` is `:unsupported` (422 `unsupported`) or `:bad_query`.
    class Error < StandardError
      attr_reader :kind

      def initialize(kind, message)
        @kind = kind
        super(message)
      end
    end

    # Collects the parameters of one statement. `p(value)` gives its placeholder.
    class Params
      attr_reader :values

      def initialize
        @values = []
      end

      def p(value)
        @values << value
        "$#{@values.size}"
      end
    end

    # One search index on a Postgres table (or view) with a text column `id`. Each field of the
    # schema is a column. The strategies:
    # - `fts`: tsvector and `ts_rank_cd`, with pg_trgm `word_similarity` for typos.
    # - `vector`: pgvector cosine distance.
    # - `hybrid`: `fts` and `vector`, mixed with reciprocal rank fusion.
    class PostgresIndex
      include QueryReader
      include PostgresKeyword
      include PostgresStatements

      FEATURES = {
        "fts" => %w[text facets highlight typo sort filters],
        "vector" => %w[vector facets sort filters],
        "hybrid" => %w[text facets highlight typo sort filters vector hybrid]
      }.freeze
      PLAIN = /\A[a-z_][a-z0-9_]*\z/
      # The SQL operator of each filter operator that takes one value.
      COMPARISONS = { "eq" => "=", "neq" => "IS DISTINCT FROM", "lt" => "<", "lte" => "<=", "gt" => ">", "gte" => ">=" }.freeze

      attr_reader :table, :strategy, :schema, :language, :tsvector

      # `schema`: `searchable`, `facets`, `sortable` (lists of column names) and `vector` (the
      # pgvector column). `tsvector`: a stored tsvector column of all the searchable fields
      # (`PostgresIndex.tsvector_column_sql`). `connection`: a proc that gives the Active Record
      # connection. The default is the connection of `ActiveRecord::Base`.
      # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
      def initialize(table:, strategy:, schema:, language: "simple", tsvector: nil, connection: nil)
        raise ArgumentError, "Unknown strategy #{strategy}" unless FEATURES.key?(strategy.to_s)

        @table = table
        @strategy = strategy.to_s
        @schema = {
          searchable: Array(schema[:searchable]).map(&:to_s),
          facets: Array(schema[:facets]).map(&:to_s),
          sortable: Array(schema[:sortable]).map(&:to_s),
          vector: schema[:vector]&.to_s
        }
        @language = language
        @tsvector = tsvector
        @connection = connection || -> { ActiveRecord::Base.connection }
      end

      def features
        FEATURES[strategy]
      end

      def self.ident(name)
        %("#{name.to_s.gsub('"', '""')}")
      end

      # The SQL of a filter. Each value is a parameter. The server checks the fields of the
      # client filter first. A policy filter of the host can name other columns of the table.
      def self.filter_sql(filter, params)
        return "(#{filter['and'].map { |f| filter_sql(f, params) }.join(' AND ').presence || 'true'})" if filter.key?("and")
        return "(#{filter['or'].map { |f| filter_sql(f, params) }.join(' OR ').presence || 'false'})" if filter.key?("or")
        return "(NOT #{filter_sql(filter['not'], params)})" if filter.key?("not")

        field_sql(filter, params)
      end

      # The SQL of a filter on one field.
      def self.field_sql(filter, params)
        column = "t.#{ident(filter['field'])}"
        value = filter["value"]
        case filter["op"]
        when "in" then value.empty? ? "false" : "#{column} IN (#{value.map { |v| params.p(v) }.join(', ')})"
        when "nin" then value.empty? ? "true" : "#{column} NOT IN (#{value.map { |v| params.p(v) }.join(', ')})"
        else
          operator = COMPARISONS[filter["op"]] || raise(Error.new(:bad_query, "No operator #{filter['op']}"))
          "#{column} #{operator} #{params.p(value)}"
        end
      end
      private_class_method :field_sql

      # The Postgres indexer (ADR 0020): SQL that adds a stored tsvector column of the searchable
      # fields, and a GIN index on it. Postgres updates a generated column on each write.
      def self.tsvector_column_sql(table:, fields:, column: "search", language: "simple")
        names = [*table.split("."), *fields, column, language]
        raise ArgumentError, "Each name must be a plain lower-case identifier" unless names.all? { |n| PLAIN.match?(n) }

        expression = fields.each_with_index.map do |field, i|
          "setweight(to_tsvector('#{language}'::regconfig, coalesce(#{ident(field)}::text, '')), '#{WEIGHTS[[i, 3].min]}')"
        end.join(" || ")
        quoted = table.split(".").map { |n| ident(n) }.join(".")
        <<~SQL.chomp
          ALTER TABLE #{quoted} ADD COLUMN IF NOT EXISTS #{ident(column)} tsvector
            GENERATED ALWAYS AS (#{expression}) STORED;
          CREATE INDEX IF NOT EXISTS #{ident("#{table.split('.').last}_#{column}_idx")} ON #{quoted} USING gin (#{ident(column)});
        SQL
      end

      # Runs a query (a `SearchQuery` of `@scribe-ts/core`, with string keys). It gives the
      # attributes of one `search-results` resource.
      def search(query)
        started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
        connection = @connection.call
        sql, binds = hits_sql(query)
        rows = select(connection, sql, binds)
        page, per_page = page_of(query)
        total = hybrid?(query) ? hybrid_total(query, rows, page) : select(connection, *count_sql(query)).first["n"].to_i
        facets = Array(query["facets"]).to_h { |facet| [facet, facet_counts(connection, query, facet)] }
        highlight = keyword?(query) ? highlight_fields(query) : []
        {
          hits: rows.map { |row| hit(row, highlight) },
          total: total, totalExact: true, page: page, perPage: per_page, facets: facets,
          tookMs: ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round
        }
      end

      # The SQL and the parameters of the hits of the page.
      def hits_sql(query)
        check!(query)
        params = Params.new
        conditions, keyword = parts(query, params)
        headlines = keyword ? headline_sql(query, keyword, params) : []
        page, per_page = page_of(query)
        sql = if keyword && query.dig("semantic", "vector")
                hybrid_sql(query, conditions, keyword, headlines, params)
              else
                flat_sql(query, conditions, keyword, headlines, params)
              end
        ["#{sql}\n LIMIT #{params.p(per_page)} OFFSET #{params.p((page - 1) * per_page)}", params.values]
      end

      # The SQL of the total of the filtered set.
      def count_sql(query)
        params = Params.new
        ["SELECT count(*) AS n FROM #{from} #{where(matched(query, params))}", params.values]
      end

      # The SQL of the counts of one facet over the filtered set, most frequent first.
      def facet_sql(query, facet)
        params = Params.new
        ["SELECT t.#{ident(facet)}::text AS value, count(*) AS count FROM #{from} #{where(matched(query, params))}\n " \
         "GROUP BY 1 ORDER BY 2 DESC, 1", params.values]
      end

      private

      def ident(name)
        self.class.ident(name)
      end

      # A hybrid statement counts its rows. A page after the last one has no row, so the first
      # page gives the total.
      def hybrid_total(query, rows, page)
        return rows.first["total"].to_i if rows.first
        return 0 if page == 1

        search(query.merge("page" => 1, "perPage" => 1, "facets" => []))[:total]
      end

      def facet_counts(connection, query, facet)
        counts = select(connection, *facet_sql(query, facet)).reject { |row| row["value"].nil? }
        counts.map { |row| { value: row["value"].to_s, count: row["count"].to_i } }
      end

      def select(connection, sql, binds)
        result = connection.select_all(sql, "Scribe search", binds)
        result.cast_values.map { |values| result.columns.zip(Array(values)).to_h }
      end

      def hit(row, highlight)
        document = row["doc"].is_a?(String) ? JSON.parse(row["doc"]) : row["doc"]
        document = document.merge("id" => document["id"].to_s)
        {
          id: document["id"],
          document: document,
          score: row["score"]&.to_f,
          highlights: highlight.to_h { |f| [f, highlight_parts(row["_h_#{f}"].to_s)] }
        }
      end

      # Splits the text of ts_headline into parts at the markers.
      def highlight_parts(text)
        result = []
        text.split(START, -1).each_with_index do |piece, n|
          if n.zero?
            result << { text: piece, match: false } unless piece.empty?
            next
          end
          matched, rest = piece.split(STOP, 2)
          result << { text: matched, match: true } unless matched.to_s.empty?
          result << { text: rest, match: false } unless rest.to_s.empty?
        end
        result
      end
    end
  end
end

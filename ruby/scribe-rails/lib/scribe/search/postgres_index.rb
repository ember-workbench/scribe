# frozen_string_literal: true

# Postgres search for `POST /search-results` (ADR 0003, 0061). The SQL is a copy of the Node
# reference, `packages/server/src/search/postgres.ts`.
#
# - Full text search: https://www.postgresql.org/docs/current/textsearch-controls.html
# - ts_headline: https://www.postgresql.org/docs/current/textsearch-controls.html#TEXTSEARCH-HEADLINE
# - pg_trgm word_similarity: https://www.postgresql.org/docs/current/pgtrgm.html
# - pgvector distance operators: https://github.com/pgvector/pgvector#querying
# - Reciprocal rank fusion: https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf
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
      FEATURES = {
        "fts" => %w[text facets highlight typo sort filters],
        "vector" => %w[vector facets sort filters],
        "hybrid" => %w[text facets highlight typo sort filters vector hybrid]
      }.freeze
      # pg_trgm `word_similarity` from this value is a typo match. It is the pg_trgm default.
      TYPO_SIMILARITY = 0.6
      # The RRF constant k of Cormack et al.
      RRF_K = 60
      # The depth of each ranked list that RRF mixes.
      RRF_DEPTH = 200
      # Markers for ts_headline. They cannot be in a document: they are control characters.
      START = "\u0002"
      STOP = "\u0003"
      WEIGHTS = %w[A B C D].freeze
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
        ["SELECT t.#{ident(facet)}::text AS value, count(*) AS count FROM #{from} #{where(matched(query, params))}\n" \
         " GROUP BY 1 ORDER BY 2 DESC, 1", params.values]
      end

      private

      def ident(name)
        self.class.ident(name)
      end
      def from
        "#{table.split('.').map { |n| ident(n) }.join('.')} t"
      end
      def vector_column
        "t.#{ident(schema[:vector])}"
      end
      def where(conditions)
        conditions.empty? ? "" : "WHERE #{conditions.join(' AND ')}"
      end
      def words(query)
        query["q"].to_s.downcase.scan(/[\p{L}\p{N}]+/)
      end
      def keyword?(query)
        words(query).any?
      end
      def hybrid?(query)
        keyword?(query) && query.dig("semantic", "vector")
      end
      def vector_literal(vector)
        "[#{vector.map { |n| Float(n) }.join(',')}]"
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

      def page_of(query)
        [query["page"] || 1, query["perPage"] || 20]
      end

      def fields(query)
        Array(query["fields"] || schema[:searchable]).map(&:to_s) & schema[:searchable]
      end

      def highlight_fields(query)
        return [] if query["highlight"] == false

        Array(query["highlight"] || fields(query))
      end

      def check!(query)
        vector = query.dig("semantic", "vector")
        raise Error.new(:unsupported, "The index does not support text") if keyword?(query) && !features.include?("text")
        raise Error.new(:unsupported, "The index does not support vector") if vector && !features.include?("vector")
        raise Error.new(:unsupported, "The index has no vector column") if vector && !schema[:vector]
      end

      # The conditions of the filter, and the keyword parts of the query.
      def parts(query, params)
        [filter_conditions(query, params), keyword_parts(query, params)]
      end

      def filter_conditions(query, params)
        query["filter"] ? [self.class.filter_sql(query["filter"], params)] : []
      end

      # Nil for a query with no word.
      def keyword_parts(query, params)
        terms = words(query)
        terms.any? ? fts(fields(query), terms, query.fetch("typo", true) != false, params) : nil
      end

      # The conditions of the matched set. A hybrid query ranks the whole filtered set, so its
      # total and its facets count the whole filtered set. Its statement has no keyword part, so
      # it gets no parameter of one: Postgres refuses a parameter that the text does not use.
      def matched(query, params)
        conditions = filter_conditions(query, params)
        keyword = query.dig("semantic", "vector") ? nil : keyword_parts(query, params)
        keyword ? conditions + [keyword[:match]] : conditions
      end

      # `fts`: each word must match the weighted tsvector of the searchable fields (the last word
      # as a prefix, because the user is still typing). With typos on, a word of four or more
      # letters also matches by pg_trgm `word_similarity`.
      def fts(fields, terms, typo, params)
        config = "#{params.p(language)}::regconfig"
        vector = weighted_sql(fields, config)
        text = "concat_ws(' ', #{fields.map { |f| "t.#{ident(f)}::text" }.join(', ')})"
        prefixed = [*terms[0...-1], "#{terms.last}:*"]
        match = terms.zip(prefixed).map do |term, exact|
          found = "(#{vector}) @@ to_tsquery(#{config}, #{params.p(exact)})"
          next "(#{found})" if !typo || term.length <= 3

          "(#{found} OR word_similarity(#{params.p(term)}, #{text}) >= #{TYPO_SIMILARITY})"
        end.join(" AND ")
        tsquery = -> { "to_tsquery(#{config}, #{params.p(prefixed.join(' & '))})" }
        # ts_rank_cd ranks the exact words. word_similarity orders the typo matches after them.
        score = -> { "(ts_rank_cd(#{vector}, #{tsquery.call}) + 0.01 * word_similarity(#{params.p(terms.join(' '))}, #{text}))" }
        { match: match, score: score, tsquery: tsquery, config: config }
      end

      # The weighted tsvector of the fields: the stored column when it has just these fields.
      def weighted_sql(fields, config)
        return "t.#{ident(tsvector)}" if tsvector && fields == schema[:searchable]

        fields.each_with_index.map do |f, i|
          "setweight(to_tsvector(#{config}, coalesce(t.#{ident(f)}::text, '')), '#{WEIGHTS[[i, 3].min]}')"
        end.join(" || ")
      end

      def headline_sql(query, keyword, params)
        highlight_fields(query).map do |f|
          "ts_headline(#{keyword[:config]}, coalesce(t.#{ident(f)}::text, ''), #{keyword[:tsquery].call}, " \
            "#{params.p("StartSel=#{START}, StopSel=#{STOP}, HighlightAll=true")}) AS #{ident("_h_#{f}")}"
        end
      end

      # The document leaves out the vector and the stored tsvector: they are large, and the
      # client does not show them.
      def doc_sql
        hidden = [schema[:vector], tsvector].compact
        "to_jsonb(t)#{hidden.map { |name| " - '#{name.gsub("'", "''")}'" }.join}"
      end

      def order(query, score)
        sort = Array(query["sort"])
        if sort.any?
          [*sort.map { |s| "t.#{ident(s['field'])} #{s['direction'] == 'desc' ? 'DESC' : 'ASC'}" }, "t.id"].join(", ")
        elsif score.present?
          "#{score} DESC, t.id"
        else
          "t.id"
        end
      end

      # One list, ordered by the keyword score or the vector distance. With no word and no
      # vector, it has no score.
      def flat_sql(query, conditions, keyword, headlines, params)
        vector = query.dig("semantic", "vector")
        score = ""
        if keyword
          conditions += [keyword[:match]]
          score = keyword[:score].call
        elsif vector
          score = "(1 - (#{vector_column} <=> #{params.p(vector_literal(vector))}::vector))"
        end
        "SELECT #{doc_sql} AS doc, #{score.presence || 'NULL::float8'} AS score#{headlines.map { |h| ", #{h}" }.join}\n" \
          "  FROM #{from} #{where(conditions)}\n ORDER BY #{order(query, score)}"
      end

      # Hybrid: reciprocal rank fusion of the keyword list and the vector list (ADR 0003).
      def hybrid_sql(query, conditions, keyword, headlines, params)
        vector = query.dig("semantic", "vector")
        ratio = query.dig("semantic", "ratio") || 0.5
        distance = "#{vector_column} <=> #{params.p(vector_literal(vector))}::vector"
        filter = conditions.any? ? "AND #{conditions.join(' AND ')}" : ""
        <<~SQL.chomp
          WITH kw AS (
            SELECT t.id, row_number() OVER (ORDER BY #{keyword[:score].call} DESC, t.id) AS r
              FROM #{from} WHERE #{keyword[:match]} #{filter}
              ORDER BY r LIMIT #{RRF_DEPTH}
          ), vec AS (
            SELECT t.id, row_number() OVER (ORDER BY #{distance}, t.id) AS r
              FROM #{from} #{where(conditions)}
              ORDER BY r LIMIT #{RRF_DEPTH}
          ), #{fused_sql(params, ratio)}
          SELECT #{doc_sql} AS doc, f.score AS score, count(*) OVER () AS total#{headlines.map { |h| ", #{h}" }.join}
            FROM fused f JOIN #{from} ON t.id = f.id
           ORDER BY #{Array(query['sort']).any? ? order(query, '') : 'f.score DESC, t.id'}
        SQL
      end

      def fused_sql(params, ratio)
        <<~SQL.chomp
          fused AS (
            SELECT id, sum(w / (#{RRF_K} + r)) AS score FROM (
              SELECT id, r, #{params.p(1 - ratio)}::float8 AS w FROM kw
              UNION ALL SELECT id, r, #{params.p(ratio)}::float8 AS w FROM vec
            ) u GROUP BY id
          )
        SQL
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

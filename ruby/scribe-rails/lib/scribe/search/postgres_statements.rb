# frozen_string_literal: true

module Scribe
  module Search
    # The SQL of the hits: one list, or two lists that reciprocal rank fusion mixes. The class gives
    # `schema`, `table`, `tsvector` and `ident`.
    module PostgresStatements
      # The RRF constant k of Cormack et al.
      RRF_K = 60
      # The depth of each ranked list that RRF mixes.
      RRF_DEPTH = 200

      private

      def from
        "#{table.split('.').map { |n| ident(n) }.join('.')} t"
      end

      def vector_column
        "t.#{ident(schema[:vector])}"
      end

      def where(conditions)
        conditions.empty? ? "" : "WHERE #{conditions.join(' AND ')}"
      end

      def vector_literal(vector)
        "[#{vector.map { |n| Float(n) }.join(',')}]"
      end

      # The conditions of the filter, and the keyword parts of the query.
      def parts(query, params)
        [filter_conditions(query, params), keyword_parts(query, params)]
      end

      def filter_conditions(query, params)
        query["filter"] ? [self.class.filter_sql(query["filter"], params)] : []
      end

      # The conditions of the matched set. A hybrid query ranks the whole filtered set, so its
      # total and its facets count the whole filtered set. Its statement has no keyword part, so
      # it gets no parameter of one: Postgres refuses a parameter that the text does not use.
      def matched(query, params)
        conditions = filter_conditions(query, params)
        keyword = query.dig("semantic", "vector") ? nil : keyword_parts(query, params)
        keyword ? conditions + [keyword[:match]] : conditions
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
        "SELECT #{doc_sql} AS doc, #{score.presence || 'NULL::float8'} AS score#{headlines.map { |h| ", #{h}" }.join}\n  " \
          "FROM #{from} #{where(conditions)}\n ORDER BY #{order(query, score)}"
      end

      # Hybrid: reciprocal rank fusion of the keyword list and the vector list (ADR 0003).
      def hybrid_sql(query, conditions, keyword, headlines, params)
        vector = query.dig("semantic", "vector")
        ratio = query.dig("semantic", "ratio") || 0.5
        distance = "#{vector_column} <=> #{params.p(vector_literal(vector))}::vector"
        <<~SQL.chomp
          WITH #{ranked_sql(conditions, keyword, distance)}, #{fused_sql(params, ratio)}
          SELECT #{doc_sql} AS doc, f.score AS score, count(*) OVER () AS total#{headlines.map { |h| ", #{h}" }.join}
            FROM fused f JOIN #{from} ON t.id = f.id
           ORDER BY #{Array(query['sort']).any? ? order(query, '') : 'f.score DESC, t.id'}
        SQL
      end

      # The keyword list and the vector list of a hybrid query, each with its ranks.
      def ranked_sql(conditions, keyword, distance)
        filter = conditions.any? ? "AND #{conditions.join(' AND ')}" : ""
        <<~SQL.chomp
          kw AS (
            SELECT t.id, row_number() OVER (ORDER BY #{keyword[:score].call} DESC, t.id) AS r
              FROM #{from} WHERE #{keyword[:match]} #{filter}
              ORDER BY r LIMIT #{RRF_DEPTH}
          ), vec AS (
            SELECT t.id, row_number() OVER (ORDER BY #{distance}, t.id) AS r
              FROM #{from} #{where(conditions)}
              ORDER BY r LIMIT #{RRF_DEPTH}
          )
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
    end
  end
end

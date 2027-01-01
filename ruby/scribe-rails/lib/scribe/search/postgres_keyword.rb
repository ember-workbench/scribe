# frozen_string_literal: true

module Scribe
  module Search
    # The SQL of the keyword part of a query: full text search, and pg_trgm for the typos. The class
    # gives `schema`, `language`, `tsvector` and `ident`.
    module PostgresKeyword
      # pg_trgm `word_similarity` from this value is a typo match. It is the pg_trgm default.
      TYPO_SIMILARITY = 0.6
      # Markers for ts_headline. They cannot be in a document: they are control characters.
      START = "\u0002"
      STOP = "\u0003"
      WEIGHTS = %w[A B C D].freeze

      private

      # Nil for a query with no word.
      def keyword_parts(query, params)
        terms = words(query)
        terms.any? ? fts(fields(query), terms, query.fetch("typo", true) != false, params) : nil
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
    end
  end
end

# frozen_string_literal: true

module Scribe
  module Search
    # Reads the parts of a query (a `SearchQuery` of `@scribe-ts/core`, with string keys). The class
    # gives `schema` and `features`.
    module QueryReader
      private

      def words(query)
        query["q"].to_s.downcase.scan(/[\p{L}\p{N}]+/)
      end

      def keyword?(query)
        words(query).any?
      end

      def hybrid?(query)
        keyword?(query) && query.dig("semantic", "vector")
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
    end
  end
end

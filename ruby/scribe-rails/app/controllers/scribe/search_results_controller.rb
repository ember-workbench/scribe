# frozen_string_literal: true

module Scribe
  # `POST /search-results` (docs/protocol.md, "Search"). It checks each search first, and runs
  # the searches only when all of them are valid.
  class SearchResultsController < ApplicationController
    OPS = %w[eq neq in nin lt lte gt gte].freeze

    def create
      items = document.is_a?(Hash) && document["data"].is_a?(Array) ? document["data"] : []
      invalid!("/data", "data is a list of searches") if items.empty?
      searches = items.each_with_index.map { |item, index| prepare(item, index) }
      results = searches.map do |config, query|
        config[:index].search(query)
      rescue Search::Error => e
        raise HttpError.one(422, e.kind == :unsupported ? "unsupported" : "invalid-arguments", e.message)
      rescue ActiveRecord::StatementInvalid => e
        raise HttpError.one(422, "invalid-arguments", "The search failed", detail: e.message)
      end
      render_document(200, { data: results.each_with_index.map do |result, n|
        { type: "search-results", id: n.to_s, attributes: result }
      end })
    end

    private

    def prepare(item, index)
      attributes = attributes_of(item)
      name = attributes["index"].to_s
      config = Scribe.config.search&.[](name)
      unless config
        raise HttpError.one(404, "not-found", "Index #{name} does not exist",
                            source: { pointer: "/data/#{index}/attributes/index" })
      end
      forbidden! unless config[:allowed].nil? || config[:allowed].call(scribe_user)
      query = check_query(config[:index].schema, attributes["query"], "/data/#{index}/attributes/query")
      # The policy filter comes after the check: it can name a column that is not in the schema.
      policy = config[:filter]&.call(scribe_user)&.deep_stringify_keys
      query["filter"] = query["filter"] ? { "and" => [policy, query["filter"]] } : policy if policy
      [config, query]
    end

    def attributes_of(item)
      item.is_a?(Hash) && item["attributes"].is_a?(Hash) ? item["attributes"] : {}
    end

    def invalid!(pointer, detail)
      raise HttpError.one(422, "invalid-arguments", "Invalid query", detail: detail, source: { pointer: pointer })
    end

    def check_query(schema, value, pointer)
      invalid!(pointer, "query is an object") unless value.is_a?(Hash)
      query = value.dup
      invalid!("#{pointer}/q", "q is a string") unless query["q"].is_a?(String)
      searchable = schema[:searchable]
      check_names(query["facets"], schema[:facets], "#{pointer}/facets")
      check_names(query["fields"], searchable, "#{pointer}/fields")
      check_names(query["highlight"], searchable, "#{pointer}/highlight")
      check_sort(query["sort"], schema[:sortable], "#{pointer}/sort")
      check_paging(query, pointer)
      check_semantic(query["semantic"], "#{pointer}/semantic") unless query["semantic"].nil?
      known = ["id", *searchable, *schema[:facets], *schema[:sortable]]
      check_filter(query["filter"], known, "#{pointer}/filter") if query["filter"]
      query
    end

    def check_sort(sort, sortable, pointer)
      invalid!(pointer, "a list of sort fields") unless sort.nil? || sort.is_a?(Array)
      Array(sort).each_with_index do |s, i|
        next if s.is_a?(Hash) && ["id", *sortable].include?(s["field"]) && %w[asc desc].include?(s["direction"])

        invalid!("#{pointer}/#{i}", "the index cannot sort by #{s.is_a?(Hash) ? s['field'] : s}")
      end
    end

    def check_paging(query, pointer)
      { "page" => nil, "perPage" => 250 }.each do |name, max|
        n = query[name]
        next if n.nil? || (n.is_a?(Integer) && n >= 1 && (max.nil? || n <= max))

        invalid!("#{pointer}/#{name}", "#{name} is a positive integer")
      end
    end

    def check_semantic(semantic, pointer)
      invalid!(pointer, "semantic is an object") unless semantic.is_a?(Hash)
      vector = semantic["vector"]
      unless vector.nil? || (vector.is_a?(Array) && vector.all?(Numeric))
        invalid!("#{pointer}/vector", "vector is a list of numbers")
      end
      ratio = semantic["ratio"]
      return if ratio.nil? || (ratio.is_a?(Numeric) && ratio.between?(0, 1))

      invalid!("#{pointer}/ratio", "ratio is a number from 0 to 1")
    end

    def check_names(names, allowed, pointer)
      return if names.nil? || names == false

      invalid!(pointer, "a list of field names") unless names.is_a?(Array)

      names.each_with_index do |name, i|
        invalid!("#{pointer}/#{i}", "the index has no field #{name}") unless allowed.include?(name.to_s)
      end
    end

    def check_filter(filter, known, pointer)
      invalid!(pointer, "a filter") unless filter.is_a?(Hash)
      %w[and or].each do |group|
        next unless filter.key?(group)

        invalid!("#{pointer}/#{group}", "#{group} is a list of filters") unless filter[group].is_a?(Array)
        return filter[group].each_with_index { |f, i| check_filter(f, known, "#{pointer}/#{group}/#{i}") }
      end
      return check_filter(filter["not"], known, "#{pointer}/not") if filter.key?("not")

      check_field(filter, known, pointer)
    end

    # A filter on one field: the field, the operator and the value.
    def check_field(filter, known, pointer)
      invalid!("#{pointer}/field", "the index has no field #{filter['field']}") unless known.include?(filter["field"])
      invalid!("#{pointer}/op", "no operator #{filter['op']}") unless OPS.include?(filter["op"])
      if %w[in nin].include?(filter["op"]) != filter["value"].is_a?(Array)
        invalid!("#{pointer}/value", "in and nin take a list, the other operators one value")
      end
      return if Array.wrap(filter["value"]).all? { |value| parameter?(value) }

      invalid!("#{pointer}/value", "a value is a text, a number or a boolean")
    end

    # Postgres takes no object, no nested list and no null character as a parameter.
    def parameter?(value)
      case value
      when String then !value.include?("\0")
      when Hash, Array then false
      else true
      end
    end
  end
end

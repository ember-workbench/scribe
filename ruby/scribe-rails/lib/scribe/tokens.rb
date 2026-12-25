# frozen_string_literal: true

require "json"
require "openssl"
require "uri"

module Scribe
  # Scoped search keys (ADR 0002). docs/protocol.md gives the format of each token.
  #
  # - Typesense: https://typesense.org/docs/latest/api/api-keys.html#generate-scoped-search-key
  # - Meilisearch: https://www.meilisearch.com/docs/learn/security/generate_tenant_token_scratch
  # - Algolia: https://www.algolia.com/doc/libraries/sdk/methods/search/generate-secured-api-key
  module Tokens
    PROVIDERS = %w[typesense meilisearch algolia].freeze

    module_function

    # The `eq` terms of a policy filter. A policy filter has only `eq` terms, joined with `and`.
    def terms(filter)
      filter = filter.symbolize_keys
      return filter[:and].flat_map { |part| terms(part) } if filter.key?(:and)
      return [[filter[:field].to_s, filter[:value]]] if filter[:op].to_s == "eq"

      raise ArgumentError, "A policy filter has only eq terms, joined with and."
    end

    # The policy filter in the filter syntax of each engine.
    def engine_filter(provider, filter)
      list = terms(filter)
      case provider.to_s
      when "typesense"
        list.map { |field, value| "#{field}:=#{typesense_value(value)}" }.join(" && ")
      when "meilisearch"
        list.map { |field, value| "#{field} = #{JSON.generate(value)}" }.join(" AND ")
      else
        list.map { |field, value| "#{field}:#{JSON.generate(value)}" }.join(" AND ")
      end
    end

    # Typesense quotes a text with backticks. Each value but a number and a boolean is a text.
    def typesense_value(value)
      return value if value.is_a?(Numeric) || value == true || value == false

      text = value.to_s
      raise ArgumentError, "A policy filter for Typesense cannot have a backtick." if text.include?("`")

      "`#{text}`"
    end

    # Mints a scoped key for one user and one index. The caller checks the provider, the index
    # and the policy first. `expires_at` is in seconds since the epoch.
    def mint(config, provider, index, user, expires_at)
      filter = engine_filter(provider, config[:filter].call(user))
      keys = config[:keys]
      case provider.to_s
      when "typesense" then typesense(keys, filter, expires_at)
      when "meilisearch" then meilisearch(keys, index, filter, expires_at)
      when "algolia" then algolia(keys, index, filter, expires_at)
      else raise ArgumentError, "No token format for #{provider}"
      end
    end

    def typesense(keys, filter, expires_at)
      key = keys[:typesense].to_s
      json = JSON.generate({ filter_by: filter, expires_at: expires_at })
      base64("#{base64(hmac(key, json))}#{key[0, 4]}#{json}")
    end

    def meilisearch(keys, index, filter, expires_at)
      key = keys.dig(:meilisearch, :key).to_s
      header = base64_url(JSON.generate({ alg: "HS256", typ: "JWT" }))
      claims = { searchRules: { index => { filter: filter } }, apiKeyUid: keys.dig(:meilisearch, :uid).to_s,
                 exp: expires_at }
      payload = base64_url(JSON.generate(claims))
      "#{header}.#{payload}.#{base64_url(hmac(key, "#{header}.#{payload}"))}"
    end

    def algolia(keys, index, filter, expires_at)
      query = URI.encode_www_form(filters: filter, validUntil: expires_at.to_s, restrictIndices: index)
      base64("#{hmac(keys[:algolia].to_s, query).unpack1('H*')}#{query}")
    end
    private_class_method :typesense, :meilisearch, :algolia, :typesense_value

    def hmac(key, message) = OpenSSL::HMAC.digest("SHA256", key, message)
    def base64(bytes) = [bytes].pack("m0")
    def base64_url(bytes) = base64(bytes).tr("+/", "-_").delete("=")
  end
end

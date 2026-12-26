# frozen_string_literal: true

module Scribe
  # Mints a scoped search key for the user (ADR 0002).
  class SearchTokensController < ApplicationController
    def create
      provider = attributes["provider"].to_s
      index = attributes["index"].to_s
      tokens = Scribe.config.tokens
      check_target(tokens, provider, index)
      forbidden! unless tokens[:allowed].nil? || tokens[:allowed].call(scribe_user, provider, index)

      expires_at = Time.now.to_i + (tokens[:ttl] || 3600)
      token = Tokens.mint(tokens, provider, index, scribe_user, expires_at)
      render_document(201, {
                        data: {
                          type: "search-tokens",
                          id: "#{provider}:#{index}:#{scribe_user_id}",
                          attributes: { provider: provider, index: index, token: token,
                                        expiresAt: Time.at(expires_at).utc.iso8601 }
                        }
                      })
    end

    private

    # The host must configure the provider and the index.
    def check_target(tokens, provider, index)
      unless tokens && Tokens::PROVIDERS.include?(provider) && tokens[:keys][provider.to_sym]
        raise HttpError.one(404, "not-found", "Token minting for #{provider} does not exist")
      end
      raise HttpError.one(404, "not-found", "Index #{index} does not exist") unless tokens[:indexes].include?(index)
    end
  end
end

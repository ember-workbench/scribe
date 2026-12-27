# frozen_string_literal: true

module Scribe
  # The base of the Scribe routes. Each answer is a JSON:API document (docs/protocol.md).
  class ApplicationController < ActionController::API
    MEDIA_TYPE = "application/vnd.api+json"
    # The largest integer of JSON. A larger offset is an error of the database.
    MAX_START = (2**53) - 1

    rescue_from StandardError do |error|
      ::Rails.logger.error("[scribe] #{error.class}: #{error.message}")
      render_errors(HttpError.one(500, "command-failed", "The command failed", detail: error.message))
    end
    rescue_from(ActiveRecord::RecordNotFound) { |error| render_errors(HttpError.one(404, "not-found", error.message)) }
    rescue_from(Stale) { |error| render_errors(error.to_http(history_reader)) }
    rescue_from(HttpError) { |error| render_errors(error) }

    private

    def scribe_user
      return @scribe_user if defined?(@scribe_user)

      @scribe_user = Scribe.config.current_user.call(self)
    end

    def scribe_user_id = Scribe.config.user_id.call(scribe_user)

    # What the user may read of the log (ADR 0019).
    def history_reader = @history_reader ||= HistoryReader.new(scribe_user)

    # The JSON body. Rails does not parse the JSON:API media type, so Scribe parses it here.
    def document
      @document ||= JSON.parse(request.raw_post.presence || "{}")
    rescue JSON::ParserError
      {}
    end

    def attributes
      data = document.is_a?(Hash) ? document["data"] : nil
      value = data.is_a?(Hash) ? data["attributes"] : nil
      value.is_a?(Hash) ? value : {}
    end

    # One value of a bracket parameter, for example `filter[q]`. Another shape gives nil.
    def query(group, name)
      values = request.query_parameters[group]
      values.is_a?(Hash) ? values[name] : nil
    end

    def filter(name) = query("filter", name)

    def render_document(status, body, seq: nil)
      response.headers[Headers::SEQ] = seq.to_s if seq
      render json: body.is_a?(String) ? body : JSON.generate(body), status: status, content_type: MEDIA_TYPE
    end

    def render_errors(error) = render_document(error.status, { errors: error.errors })

    def forbidden! = raise(HttpError.one(403, "forbidden", "Not allowed"))

    def page_size
      size = Integer(query("page", "size") || 20, exception: false)
      size&.positive? ? [size, 100].min : 20
    end

    # The place of the first item of the page. A cursor below zero is the start of the list.
    def page_start = Integer(query("page", "cursor") || 0, exception: false).to_i.clamp(0, MAX_START)

    # The link of the next page: the same query with a new cursor.
    def next_link(path, query, cursor)
      "#{request.script_name}#{path}?#{query.merge('page[size]' => page_size, 'page[cursor]' => cursor).to_query}"
    end
  end
end

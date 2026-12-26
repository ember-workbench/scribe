# frozen_string_literal: true

module Scribe
  # The history of a scope, and undo and redo.
  class HistoryController < ApplicationController
    def index
      scope = filter("scope")
      # `filter[scope][]=` gives a list. The hook of the history gets one scope, so this refuses it.
      unless scope.is_a?(String) && scope.present?
        raise HttpError.one(422, "invalid-arguments", "filter[scope] is required",
                            source: { parameter: "filter[scope]" })
      end

      entries, more = Log.history(scope, page_start, page_size, history_reader)
      link = more && next_link("/history-entries", { "filter[scope]" => scope }, page_start + page_size)
      render_document(200, { data: entries, links: { next: link || nil } })
    end

    def undo = change_entry(undo: true)

    def redo = change_entry(undo: false)

    private

    # The answer has each log row of the entry, so the user must be able to read all of them. Then
    # the policy hook of each command of the entry must allow the user.
    def change_entry(undo:)
      entry = Log.undo(attributes["entry"].to_s, undo: undo) do |members|
        forbidden! if history_reader.readable(members).size < members.size
        forbidden! unless members.all? { |member| member.allowed?(scribe_user) }
      end
      render_document(201, { data: entry })
    end
  end
end

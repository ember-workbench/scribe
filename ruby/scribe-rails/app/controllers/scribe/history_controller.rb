# frozen_string_literal: true

module Scribe
  # The history of a scope, and undo and redo.
  class HistoryController < ApplicationController
    def index
      scope = filter("scope")
      if scope.blank?
        raise HttpError.one(422, "invalid-arguments", "filter[scope] is required",
                            source: { parameter: "filter[scope]" })
      end

      entries, more = Log.history(scope, page_start, page_size)
      link = more && next_link("/history-entries", { "filter[scope]" => scope }, page_start + page_size)
      render_document(200, { data: entries, links: { next: link || nil } })
    end

    def undo = change_entry(undo: true)

    def redo = change_entry(undo: false)

    private

    # The policy hook of each command of the entry must allow the user.
    def change_entry(undo:)
      entry = Log.undo(attributes["entry"].to_s, undo: undo) do |members|
        forbidden! unless members.all? { |member| member.allowed?(scribe_user) }
      end
      render_document(201, { data: entry })
    end
  end
end

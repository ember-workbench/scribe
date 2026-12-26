# frozen_string_literal: true

module Scribe
  # The first answer to a write with `X-Command-Client-Id`. A retry with the same id and user
  # gets it again, and applies nothing.
  class Reply < ActiveRecord::Base
    def self.for(actor, client_id) = client_id && find_by(actor_id: actor, client_id: client_id)

    # The context of the run in this answer, or nil when it is not an answer of a run of the command.
    def context_of(command_id)
      document = JSON.parse(body.to_s)
      data = document["data"] if document.is_a?(Hash)
      run = data["attributes"] if data.is_a?(Hash)
      run["context"] if run.is_a?(Hash) && run["command"] == command_id
    rescue JSON::ParserError
      nil
    end
  end
end

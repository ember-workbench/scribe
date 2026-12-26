# frozen_string_literal: true

module Scribe
  # The write wrapper of a host controller (ADR 0010):
  #
  #   class NotesController < ApplicationController
  #     include Scribe::CommandWrites
  #     scribe_commands only: %i[update destroy]
  #
  #     def update
  #       note = Note.find(params[:id])
  #       scribe_check_version!(note)
  #       before = note.attributes
  #       note.update!(note_params)
  #       Scribe.record(note, before, note.attributes)
  #       render json: note
  #     end
  #   end
  #
  # A request with `X-Command` runs the action in one transaction with an open command. A 2xx
  # answer keeps the writes and the log row, and sets `X-Command-Seq`. Another answer or an error
  # rolls back all of it. A request without `X-Command` runs as usual.
  module CommandWrites
    extend ActiveSupport::Concern

    class_methods do
      def scribe_commands(**options)
        around_action(:scribe_command, **options)
      end
    end

    private

    # The version of `If-Match`, or nil for no check.
    def scribe_if_match
      @scribe_headers&.dig(:if_match)
    end

    # Raises `Scribe::Stale` (a 409 answer) when `If-Match` names another version of the record.
    def scribe_check_version!(instance)
      Log.check_version!(instance, scribe_if_match)
    end

    def scribe_command(&action)
      @scribe_headers = Headers.from_request(request)
      command = @scribe_headers[:command]
      return action.call unless command

      actor = Scribe.config.user_id.call(Scribe.config.current_user.call(self))
      reply = Reply.for(actor, @scribe_headers[:client_id])
      return scribe_replay(reply) if reply

      seq = scribe_transaction(command, actor, &action)
      response.headers[Headers::SEQ] = seq.to_s if seq
    rescue HttpError => e
      scribe_render_errors(e)
    rescue Stale => e
      scribe_render_errors(e.to_http(HistoryReader.new(Scribe.config.current_user.call(self))))
    end

    # The host can have a transaction open. With the savepoint, the rollback works there too.
    def scribe_transaction(command, actor, &action)
      seq = nil
      LogEntry.transaction(requires_new: true) do
        seq = scribe_log_open(command, actor, &action)
        raise ActiveRecord::Rollback unless response.successful?

        scribe_keep_reply(actor, seq)
      end
      response.successful? ? seq : nil
    end

    # Keeps the answer for a retry, in the transaction of the write. So a retry that runs at the
    # same time as the first request fails on the unique index, and it applies nothing. This is
    # only for a user with an id: the index permits more than one row with no actor.
    def scribe_keep_reply(actor, seq)
      client_id = @scribe_headers[:client_id]
      return unless client_id

      Reply.create!(actor_id: actor, client_id: client_id, status: response.status,
                    content_type: response.media_type, body: response.body, seq: seq)
    end

    def scribe_log_open(command, actor, &action)
      _, seq = Log.open(command_id: command[:id], scope: command[:scope], actor: actor,
                        group: @scribe_headers[:group], client_id: @scribe_headers[:client_id], &action)
      seq
    end

    def scribe_replay(reply)
      response.headers[Headers::SEQ] = reply.seq.to_s if reply.seq
      render body: reply.body, status: reply.status, content_type: reply.content_type
    end

    def scribe_render_errors(error)
      self.response_body = nil
      render json: JSON.generate({ errors: error.errors }), status: error.status,
             content_type: ApplicationController::MEDIA_TYPE
    end
  end
end

# frozen_string_literal: true

module Scribe
  # One logged command: a sequence number in its scope, and its change rows.
  class LogEntry < ActiveRecord::Base
    has_many :change_rows, -> { order(:position) }, class_name: "Scribe::Change", dependent: :delete_all

    # True when the policy hook of the command lets the user undo or redo this row. A write of a
    # host controller can name a command that is not in `config.commands`: it has no hook.
    def allowed?(user)
      command = Scribe.config.find_command(command_id)
      command.nil? || command.allowed?(user, policy_context(user))
    end

    private

    # For a run of another user, the hook gets the context of that run. For an own run, it gets
    # an empty context, as in the catalog: the run already had this check, and the record can be
    # gone now, for example after a delete. A write of a host controller has no context.
    def policy_context(user)
      return {} if actor_id == Scribe.config.user_id.call(user)&.to_s

      Reply.for(actor_id, client_id)&.context_of(command_id) || {}
    end
  end
end

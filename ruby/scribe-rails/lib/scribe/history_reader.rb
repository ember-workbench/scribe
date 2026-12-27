# frozen_string_literal: true

module Scribe
  # What one user may read of the log, for one request (ADR 0019). It asks the hook
  # `config.reads_all_history` one time for each scope. Only `true` permits the rows of other
  # users. A request with no user has no own rows.
  class HistoryReader
    # The id of the user in the log, or nil when the request has no user.
    attr_reader :actor

    def initialize(user)
      @user = user
      @actor = user.nil? ? nil : Scribe.config.user_id.call(user).to_s.presence
      @answers = {}
    end

    # True when the user may read the log rows of all users in the scope.
    def all?(scope)
      @answers.fetch(scope) do
        hook = Scribe.config.reads_all_history
        @answers[scope] = hook ? hook.call(@user, scope) == true : false
      end
    end

    # True for an own log row, and for one in a scope that the app permits.
    def reads?(actor, scope)
      (!@actor.nil? && actor == @actor) || all?(scope.to_s)
    end

    # The log rows of a history entry that the user may read.
    def readable(members) = members.select { |member| reads?(member.actor_id, member.scope) }
  end
end

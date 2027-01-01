# frozen_string_literal: true

# The command server of Scribe for Rails: its settings, and the record of a write.
module Scribe
  # The settings of the host app. Set them in an initializer with `Scribe.configure`.
  class Configuration
    # The command classes, or their names (names load on use, so code reload works).
    attr_accessor :commands
    # The current user of a request. A proc of the controller. Scribe ships no auth (ADR 0012).
    attr_accessor :current_user
    # The id of a user, as a string, for the log and the token id.
    attr_accessor :user_id
    # The policy hook of the history (ADR 0019): a proc of the user and the scope. It gives `true`
    # when the user may read the log rows of all users in the scope. With another answer, or with
    # no hook, a user reads only the own log rows, and can undo and redo only the own entries.
    attr_accessor :reads_all_history
    # Token minting (ADR 0002): `keys`, `indexes`, `filter` (a proc of the user), and the
    # optional `allowed` (a proc of the user, the provider and the index) and `ttl` (seconds).
    attr_accessor :tokens
    # The indexes of `POST /search-results`, by name. Each value has `index` (for example a
    # `Scribe::Search::PostgresIndex`), and the optional policy hooks `allowed` (a proc of the
    # user; false gives 403) and `filter` (a proc of the user that gives a filter, joined to the
    # query filter with `and`).
    attr_accessor :search
    # The indexers, by name: `Scribe::Indexer` objects. `Scribe::Indexed` and the task
    # `scribe:reindex` find them here.
    attr_accessor :indexers

    def initialize
      @commands = []
      @current_user = lambda do |controller|
        controller.respond_to?(:current_user, true) ? controller.send(:current_user) : nil
      end
      @user_id = ->(user) { user.respond_to?(:id) ? user.id.to_s : user&.to_s }
      @reads_all_history = nil
      @tokens = nil
      @search = {}
      @indexers = {}
      @reverters = {}
    end

    # The command classes (ADR 0018). It refuses a class with no id or no title, a second class
    # with the same id, and a class with a method in the place of the policy hook.
    def command_classes
      classes = Array(commands).map { |command| command.is_a?(String) ? command.constantize : command }
      check_commands(classes)
      classes
    end

    def find_command(id)
      command_classes.find { |command| command.command_id == id }
    end

    # Registers the reverter of a model name (ADR 0010). A model without one gets a
    # `Scribe::Reverter` of its Active Record class.
    def register_reverter(model, reverter)
      @reverters[model.to_s] = reverter
    end

    def reverter_for(change)
      @reverters[change.model] || Reverter.new(change.record_type.constantize)
    end

    private

    def check_commands(classes)
      classes.each_with_object({}) do |command, seen|
        id = command.command_id
        raise ArgumentError, "Scribe: #{command.name || command.inspect} has no id." if id.blank?

        other = seen[id]
        if other
          raise ArgumentError,
                %(Scribe: #{command.name || command.inspect} and #{other.name || other.inspect} have the same id "#{id}".)
        end
        raise ArgumentError, %(Scribe: "#{id}" has no title.) if command.command_title.blank?

        check_hook(command)
        seen[id] = command
      end
    end

    # The policy hook is the block of the macro `allowed` or the policy of `policy`. A method with
    # that name is not a hook, so a method in the place of the hook is an error.
    def check_hook(command)
      giver = hook_class(command)
      on_instance = %i[allowed allowed?].any? do |name|
        (command.method_defined?(name) || command.private_method_defined?(name)) &&
          misplaced?(command.instance_method(name), giver, any: command.command_policy.nil?)
      end
      return unless on_instance || misplaced?(command.method(:allowed), giver.singleton_class)

      raise ArgumentError, %(Scribe: "#{command.command_id}" has a method `allowed` in the place of its hook. ) \
                           "Give the hook as a block: allowed { … }."
    end

    # The class that gives the hook of the command: the command or a parent. With no hook, `Command`.
    def hook_class(command)
      policy = command.command_policy
      return Command if policy.nil?

      command = command.superclass while command < Command && command.superclass.command_policy.equal?(policy)
      command
    end

    # True when the command, or a parent below the class of the hook, gives the method. The method has
    # the two parameters of a hook, or `any` parameters. A host can extend the macro with other
    # parameters.
    def misplaced?(method, giver, any: false)
      (any || method.arity == 2) && giver.ancestors.exclude?(method.owner)
    end
  end

  class << self
    def config = @config ||= Configuration.new

    def configure
      yield config
    end

    # Records one write in the open command (ADR 0010). `before` and `after` are attribute
    # hashes: no `before` is a create, no `after` is a delete. With no open command (a job, a
    # console task), it does nothing.
    def record(instance, before, after) = Log.record(instance, before, after)
  end
end

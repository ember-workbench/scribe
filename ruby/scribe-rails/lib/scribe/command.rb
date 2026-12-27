# frozen_string_literal: true

module Scribe
  # The base class of a command (ADR 0011). A subclass sets its catalog entry with class macros
  # and does its work in `call`:
  #
  #   class RenameNote < Scribe::Command
  #     id "note.rename"
  #     title "Rename the note"
  #     needs :note
  #     arguments type: "object", properties: { title: { type: "string" } }, required: ["title"]
  #     undoable
  #     scope "notes:1"
  #     policy NotePolicy, :update?
  #
  #     def call
  #       note = Note.find(context["note"])
  #       check_version!(note)
  #       before = note.attributes
  #       note.update!(title: arguments["title"])
  #       record(note, before, note.attributes)
  #       nil
  #     end
  #   end
  #
  # `call` gives the result of the run (a JSON value), or nil.
  class Command
    class_attribute :command_id, :command_title, :command_section, :command_aliases, :command_keys,
                    :command_needs, :command_arguments, :command_steps, :command_undoable, :command_job,
                    :command_scope, :command_policy, instance_writer: false
    self.command_aliases = []
    self.command_keys = []
    self.command_needs = []
    self.command_arguments = { type: "object", properties: {} }
    self.command_steps = []
    self.command_undoable = false
    self.command_job = false

    # The id of the protocol (ADR 0009): a letter, then letters, digits, dots and underscores.
    ID = /\A[a-z][A-Za-z0-9_.]{0,199}\z/

    class << self
      def id(value)
        value = value.to_s
        raise ArgumentError, %(Scribe::Command: bad id "#{value}".) unless ID.match?(value)

        self.command_id = value
      end

      def title(value) = self.command_title = value
      def section(value) = self.command_section = value.to_s
      def aliases(*values) = self.command_aliases = values.flatten.map(&:to_s)
      def keys(*values) = self.command_keys = values.flatten.map(&:to_s)
      def needs(*keys) = self.command_needs = keys.flatten.map(&:to_s)
      def arguments(schema) = self.command_arguments = schema

      # One step of the palette: the argument that it asks for. `source` is `server`, `search`
      # or `schema`.
      def step(name, title:, source:, index: nil, preview: nil)
        step = { name: name.to_s, title: title, source: source.to_s, index: index, preview: preview }.compact
        self.command_steps = command_steps + [step]
      end

      # True: the log keeps the writes of a run, so the user can undo them.
      def undoable(value = true) = self.command_undoable = value

      # True: a run is an Active Job, and the run answers 202 (ADR 0013).
      def job(value = true) = self.command_job = value
      def job? = command_job

      # The scope of the logged writes: a string, or a block of the context. `X-Command` can
      # give another scope.
      def scope(value = nil, &block) = self.command_scope = block || value

      def scope_for(context)
        command_scope.respond_to?(:call) ? command_scope.call(context) : command_scope
      end

      # The policy hook (ADR 0012) as a plain block of the user and the context. With no block, it
      # is an error: else a proc that is nil gives a command that every user may run.
      def allowed(&block)
        raise ArgumentError, "Scribe::Command: allowed needs a block." unless block

        self.command_policy = block
      end

      # The policy hook as a Pundit policy: `policy_class.new(user, context).public_send(query)`.
      # A Pundit policy has this shape, so Scribe does not need the Pundit gem.
      def policy(policy_class, query)
        self.command_policy = ->(user, context) { policy_class.new(user, context).public_send(query) }
      end

      def allowed?(user, context)
        command_policy.nil? || command_policy.call(user, context) == true
      end

      # The `commands` resource of the catalog.
      def resource
        attributes = {
          title: command_title,
          section: command_section,
          aliases: command_aliases.presence,
          keys: command_keys.presence,
          needs: command_needs,
          arguments: command_arguments,
          steps: command_steps.presence,
          undoable: command_undoable
        }.compact
        { type: "commands", id: command_id, attributes: attributes }
      end
    end

    attr_reader :arguments, :context, :user, :if_match, :run

    def initialize(arguments: {}, context: {}, user: nil, if_match: nil, run: nil)
      @arguments = arguments
      @context = context
      @user = user
      @if_match = if_match
      @run = run
    end

    # The work of the command. Gives the result of the run, or nil.
    def call = nil

    # The options of a step for the typed text `q`: a list of hashes with `label`, `value`, and
    # optional `description`, `kind` and `preview`. The server cuts the list into pages.
    def options(_step, _q) = []

    # Records one write in the open command (ADR 0010).
    def record(instance, before, after) = Scribe.record(instance, before, after)

    # Raises `Scribe::Stale` when `If-Match` names another version of the record.
    def check_version!(instance) = Scribe::Log.check_version!(instance, if_match)

    # In a job: sets the progress of the run, from 0 to 1.
    def progress(fraction)
      run&.update!(status: "running", progress: fraction)
    end

    # In a job: stops this step of the job and runs `call` again in a new job. The run stays
    # `running`. A long job uses it to give back its worker between steps.
    def requeue
      @requeued = true
      nil
    end

    def requeued? = @requeued == true
  end
end

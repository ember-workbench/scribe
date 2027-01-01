# frozen_string_literal: true

module Scribe
  # The command log beside the application tables (ADR 0010): open, record, commit, revert.
  module Log
    OpenCommand = Struct.new(:changes)
    # Fields that an update does not keep as a change.
    SKIP = %w[id version created_at updated_at].freeze

    module_function

    # Runs the block in one transaction, with an open command. When the block recorded a change,
    # it writes one log row in the same transaction. Gives the result of the block and the seq
    # of the log row (or nil).
    #
    # The caller can have a transaction open. Active Record ignores `ActiveRecord::Rollback` in a
    # nested transaction, so this one has a savepoint: the block can always take its work back.
    def open(command_id:, scope:, actor:, group: nil, client_id: nil)
      LogEntry.transaction(requires_new: true) do
        previous = Current.command
        Current.command = OpenCommand.new([])
        begin
          result = yield
          changes = Current.command.changes
        ensure
          Current.command = previous
        end
        seq = changes.empty? ? nil : append(command_id, scope, actor, group, client_id, changes)
        [result, seq]
      end
    end

    def record(instance, before, after)
      open = Current.command
      return nil unless open

      before = before&.as_json
      after = after&.as_json
      before_kept, after_kept = kept(before, after)
      open.changes << {
        model: instance.class.model_name.singular,
        record_type: instance.class.name,
        record_id: instance.id.to_s,
        op: op_of(before, after),
        before: before_kept,
        after: after_kept,
        version_before: before&.fetch("version", nil),
        version_after: after&.fetch("version", nil)
      }
      nil
    end

    def op_of(before, after)
      return "create" if before.nil?

      after.nil? ? "delete" : "update"
    end
    private_class_method :op_of

    # An update keeps only the changed fields. A create and a delete keep the full record.
    def kept(before, after)
      return [before, after] unless before && after

      keys = (before.keys | after.keys).reject { |key| SKIP.include?(key) || before[key] == after[key] }
      [before.slice(*keys), after.slice(*keys)]
    end
    private_class_method :kept

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def append(command_id, scope, actor, group, client_id, changes)
      # shortcut: max + 1 in the transaction, with a unique index on (scope, seq); a write that
      # races another write in the same scope fails. Use a lock row per scope if that happens.
      seq = LogEntry.where(scope: scope).maximum(:seq).to_i + 1
      entry = LogEntry.create!(seq: seq, scope: scope, command_id: command_id, actor_id: actor,
                               client_id: client_id, group_key: group, entry_key: group || SecureRandom.uuid)
      changes.each_with_index { |change, position| entry.change_rows.create!(change.merge(position: position)) }
      seq
    end

    # Raises `Stale` when `if_match` is set and the record is at another version.
    def check_version!(instance, if_match)
      return if if_match.nil? || instance.version == if_match

      raise stale(instance.class.model_name.singular, instance.id.to_s, instance.version)
    end

    # The error of a record that changed, with the last logged write of the record.
    def stale(model, record_id, version, title = "The record changed")
      actor, seq, scope = Change.joins(:log_entry).where(model: model, record_id: record_id)
                                .order("scribe_log_entries.id DESC")
                                .pick("scribe_log_entries.actor_id", "scribe_log_entries.seq", "scribe_log_entries.scope")
      Stale.new({ actor: actor && { id: actor }, seq: seq, version: version }, title, scope: scope)
    end

    # One page of the history entries of a scope, newest first. Gives the entries and true when
    # a next page exists. With a `HistoryReader`, the page has only the log rows that its user may
    # read (ADR 0019). With no reader, it has all of them: the caller makes its own check.
    def history(scope, start, size, reader = nil)
      rows = readable_rows(scope, reader)
      keys = rows.group(:entry_key).order(Arel.sql("MAX(seq) DESC")).offset(start).limit(size + 1).pluck(:entry_key)
      page = keys.first(size)
      members = LogEntry.where(entry_key: page).includes(:change_rows).order(:id).group_by(&:entry_key)
      [page.filter_map { |key| readable_entry(key, members.fetch(key), reader) }, keys.size > size]
    end

    # The log rows of a scope that count for the pages of the reader.
    def readable_rows(scope, reader)
      rows = LogEntry.where(scope: scope)
      return rows if reader.nil? || reader.all?(scope)

      reader.actor ? rows.where(actor_id: reader.actor) : rows.none
    end
    private_class_method :readable_rows

    # The entry with the log rows that the reader may read, or nil. The check of each row comes
    # after the query of the keys: a group can have rows in more than one scope, and another user
    # can add a row at any time.
    def readable_entry(key, members, reader)
      rows = reader ? reader.readable(members) : members
      entry(key, rows, whole: rows.size == members.size) if rows.any?
    end
    private_class_method :readable_entry

    def members(key) = LogEntry.where(entry_key: key).includes(:change_rows).order(:id).to_a

    # The entry of some log rows. `whole` is false when the user may not read each of its rows.
    def entry(key, rows, whole: true)
      attributes = entry_attributes(rows.last, rows.flat_map(&:change_rows))
      attributes[:undoable] &&= whole
      { type: "history-entries", id: key, attributes: attributes }
    end

    # The attributes of an entry, from its last log row and all its changes.
    def entry_attributes(last, changes)
      {
        seq: last.seq,
        command: last.command_id,
        scope: last.scope,
        group: last.group_key,
        actor: last.actor_id && { id: last.actor_id },
        createdAt: last.created_at.utc.iso8601(3),
        undone: last.undone,
        undoable: last.undone ? false : moved(changes).nil?,
        changes: changes.map(&:to_protocol)
      }
    end
    private_class_method :entry_attributes

    # The last change of each record in a list of changes.
    def latest(changes) = changes.reverse.uniq { |change| [change.model, change.record_id] }

    # The first record that is not at the version that the log wrote, or nil.
    def moved(changes)
      latest(changes).find do |change|
        version = Scribe.config.reverter_for(change).version(change.record_id)
        change.op == "delete" ? !version.nil? : version != change.version_after
      end
    end

    # Undoes (or redoes) the group of a history entry. Gives the entry after the change. An
    # optional block gets the log rows of the entry first, and it can raise to refuse the change.
    def undo(key, undo:)
      LogEntry.transaction do
        members = members(key)
        raise HttpError.one(404, "not-found", "History entry #{key} does not exist") if members.empty?

        yield members if block_given?
        last = members.last
        if last.undone == undo
          raise HttpError.one(409, "not-writable", undo ? "The entry is already undone" : "The entry is not undone")
        end

        changes = members.flat_map(&:change_rows)
        versions = undo ? revert_all(changes) : redo_all(changes, last.undo_versions || {})
        LogEntry.where(entry_key: key).update_all(undone: undo, undo_versions: versions)
        entry(key, members(key))
      end
    end

    def revert_all(changes)
      stale!(moved(changes))
      changes.reverse.each_with_object({}) do |change, versions|
        reverter = Scribe.config.reverter_for(change)
        case change.op
        when "create" then reverter.destroy(change.record_id)
        when "delete" then reverter.create(change.before.except("version").merge("version" => change.version_before))
        else reverter.update(change.record_id, change.before)
        end
        versions["#{change.model}:#{change.record_id}"] = reverter.version(change.record_id)
      end
    end

    def redo_all(changes, undo_versions)
      stale!(latest(changes).find do |change|
        Scribe.config.reverter_for(change).version(change.record_id) != undo_versions["#{change.model}:#{change.record_id}"]
      end)
      changes.each do |change|
        reverter = Scribe.config.reverter_for(change)
        case change.op
        when "create" then reverter.create(change.after.except("version"))
        when "delete" then reverter.destroy(change.record_id)
        else reverter.update(change.record_id, change.after)
        end
      end
      {}
    end

    def stale!(change)
      return unless change

      version = Scribe.config.reverter_for(change).version(change.record_id)
      raise stale(change.model, change.record_id, version, "A record changed after this entry")
    end
  end
end

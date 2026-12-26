# frozen_string_literal: true

# The tables of the command log, the runs and the retry answers (ADR 0010).
class CreateScribeTables < ActiveRecord::Migration[7.1]
  def change
    create_log_entries
    create_changes
    create_runs
    create_replies
  end

  private

  def create_log_entries
    create_table :scribe_log_entries do |t|
      t.integer :seq, null: false
      t.string :scope
      t.string :command_id, null: false
      t.string :actor_id
      t.string :client_id
      t.string :group_key
      t.string :entry_key, null: false
      t.boolean :undone, null: false, default: false
      t.json :undo_versions
      t.timestamps
      t.index %i[scope seq], unique: true
      t.index :entry_key
    end
  end

  def create_changes
    create_table :scribe_changes do |t|
      t.references :log_entry, null: false, foreign_key: { to_table: :scribe_log_entries }
      t.integer :position, null: false
      t.string :model, null: false
      t.string :record_type, null: false
      t.string :record_id, null: false
      t.string :op, null: false
      t.json :before
      t.json :after
      t.integer :version_before
      t.integer :version_after
      t.index %i[model record_id]
    end
  end

  def create_runs
    create_table :scribe_runs, id: :string do |t|
      t.string :command_id, null: false
      t.json :arguments
      t.json :context
      t.string :status, null: false
      t.float :progress
      t.json :result
      t.integer :seq
      t.json :error
      t.string :actor_id
      t.timestamps
    end
  end

  def create_replies
    create_table :scribe_replies do |t|
      t.string :actor_id
      t.string :client_id, null: false
      t.integer :status, null: false
      t.string :content_type
      t.text :body
      t.integer :seq
      t.timestamps
      t.index %i[actor_id client_id], unique: true
    end
  end
end

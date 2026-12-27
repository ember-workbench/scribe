# frozen_string_literal: true

# The commands of the conformance app (docs/protocol.md).
module NoteCommands
  TITLE = { type: "string", minLength: 1, maxLength: 80 }.freeze

  # Each write of the app is in one scope.
  class Base < Scribe::Command
    scope "notes:1"
  end

  class NavHome < Base
    id "nav.home"
    title "Go to the home page"
    section "go-to"

    def call = { href: "/" }
  end

  class CreateNote < Base
    id "note.create"
    title "Create a note"
    arguments type: "object", properties: { title: TITLE }, required: ["title"]
    undoable

    def call
      note = Note.create!(id: Note.maximum(:id).to_i + 1, title: arguments["title"], body: "")
      record(note, nil, note.attributes)
      { id: note.id.to_s }
    end
  end

  class RenameNote < Base
    id "note.rename"
    title "Rename the note"
    needs :note
    arguments type: "object", properties: { title: TITLE }, required: ["title"]
    undoable

    def call
      note = Note.find(context["note"])
      check_version!(note)
      before = note.attributes
      note.update!(title: arguments["title"])
      record(note, before, note.attributes)
      nil
    end
  end

  class DeleteNote < Base
    id "note.delete"
    title "Delete the note"
    needs :note
    undoable
    # For Bob, the hook gives nothing for the note 1, and `false` for the note 3.
    allowed do |user, context|
      next if user == "bob" && context["note"] == "1"

      !(user == "bob" && context["note"] == "3")
    end

    def call
      note = Note.find(context["note"])
      check_version!(note)
      before = note.attributes
      note.destroy!
      record(note, before, nil)
      nil
    end
  end

  class OpenNote < Base
    id "note.open"
    title "Open a note"
    arguments type: "object", properties: { note: { type: "string" } }, required: ["note"]
    step :note, title: "Choose a note", source: :server, preview: true

    def options(_step, q)
      Note.where("LOWER(title) LIKE ?", "%#{Note.sanitize_sql_like(q.downcase)}%").order(:id).map do |note|
        { label: note.title, value: note.id.to_s, kind: "Note", preview: { body: note.body } }
      end
    end

    def call = { href: "/notes/#{arguments['note']}" }
  end

  # A job of two steps: the first poll sees progress 0.5, the second sees the result.
  class ExportNotes < Base
    id "note.export"
    title "Export the notes"
    job

    def call
      return { count: Note.count } if run.progress.to_f >= 0.5

      progress 0.5
      requeue
    end
  end

  class PurgeNotes < Base
    id "admin.purge"
    title "Delete all notes"
    undoable
    allowed { |user, _context| user == "ada" }

    def call
      Note.order(:id).each do |note|
        before = note.attributes
        note.destroy!
        record(note, before, nil)
      end
      nil
    end
  end

  # Its hook gives nothing, so no user may run it.
  class NoAnswer < Base
    id "policy.none"
    title "Run a command whose hook gives nothing"
    allowed { nil }
  end
end

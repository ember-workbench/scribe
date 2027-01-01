# frozen_string_literal: true

# A host endpoint with the write wrapper, for the specs of `Scribe::CommandWrites`.
class NotesController < ActionController::API
  include Scribe::CommandWrites

  scribe_commands only: :update

  def update
    note = Note.find(params[:id])
    scribe_check_version!(note)
    before = note.attributes
    if note.update(title: JSON.parse(request.raw_post)["title"])
      Scribe.record(note, before, note.attributes)
      render json: { id: note.id.to_s, title: note.title, version: note.version }
    else
      render json: { errors: note.errors.full_messages }, status: :unprocessable_content
    end
  end
end

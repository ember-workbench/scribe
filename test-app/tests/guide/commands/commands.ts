// Copied from the guide page docs-app/app/templates/palette/commands.md so that the sample runs. Keep the two the same.
import Service, { service } from '@ember/service'
import { tracked } from '@glimmer/tracking'
import { Command, CommandRegistry, type Run, type Undo } from '@scribe-ts/palette'

// The host objects that the guide sample calls. They are not part of the sample.
export class NotesService extends Service {
  @tracked pinned: string[] = []
  get text() {
    return this.pinned.join(', ')
  }
  pin(id: string) {
    this.pinned = [...this.pinned, id]
  }
  unpin(id: string) {
    this.pinned = this.pinned.filter(pinned => pinned !== id)
  }
}

export class PinNote extends Command {
  static id = 'note.pin'
  static title = 'Pin the note'
  static aliases = ['favorite']
  static keys = ['Mod+P']
  static needs = ['note'] as const

  @service declare notes: NotesService

  run({ context }: Run<typeof PinNote>) {
    return this.notes.pin(context.note)
  }

  undo(_result: unknown, { context }: Undo<typeof PinNote>) {
    return this.notes.unpin(context.note)
  }
}

export const commands = new CommandRegistry([PinNote])

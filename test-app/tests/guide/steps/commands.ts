// Copied from the guide page docs-app/app/templates/palette/steps-and-preview.md so that the sample runs. Keep the two the same.
import Service, { service } from '@ember/service'
import { tracked } from '@glimmer/tracking'
import { Command, type OptionLoader, type OptionPage, type Run } from '@scribe-ts/palette'

// The host objects that the guide sample calls. They are not part of the sample.
export class LabelsService extends Service {
  setColor(_color: string) {
    return undefined
  }
}
const FOLDERS = [
  { id: 'f1', name: 'Inbox' },
  { id: 'f2', name: 'Ideas' },
  { id: 'f3', name: 'Archive' },
]
export class FoldersService extends Service {
  @tracked moved: string[] = []
  get text() {
    return this.moved.join(', ')
  }
  async search(q: string) {
    return FOLDERS.filter(folder => folder.name.toLowerCase().startsWith(q.toLowerCase()))
  }
  move(note: string, folder: string) {
    this.moved = [...this.moved, `${note} → ${folder}`]
  }
}

const COLORS = [
  { name: 'Amber', hex: '#ffbf00' },
  { name: 'Blue', hex: '#0000ff' },
  { name: 'Coral', hex: '#ff7f50' },
  { name: 'Denim', hex: '#1560bd' },
]

// Two colors on each page. The cursor is the index of the first color of the page.
const colors: OptionLoader = async (q, { cursor }) => {
  const all = COLORS.filter(color => color.name.toLowerCase().includes(q.toLowerCase()))
  const start = Number(cursor ?? 0)
  return {
    options: all.slice(start, start + 2).map(color => ({
      label: color.name,
      value: color.name.toLowerCase(),
      kind: 'Color',
      preview: { name: color.name, hex: color.hex },
    })),
    next: start + 2 < all.length ? String(start + 2) : null,
  }
}

export class PaintLabel extends Command {
  static id = 'label.color'
  static title = 'Choose a label color'
  static aliases = ['paint']
  static steps = [
    { name: 'color', title: 'Choose a color', options: colors, preview: true },
  ] as const

  @service declare labels: LabelsService

  run({ args }: Run<typeof PaintLabel>) {
    return this.labels.setColor(args.color)
  }
}

export class MoveNote extends Command {
  static id = 'note.move'
  static title = 'Move the note'
  static needs = ['note'] as const
  static steps = [{ name: 'folder', title: 'Choose a folder' }] as const

  @service declare folders: FoldersService

  async options(_step: string, q: string): Promise<OptionPage> {
    const found = await this.folders.search(q)
    return { options: found.map(folder => ({ label: folder.name, value: folder.id })), next: null }
  }

  run({ args, context }: Run<typeof MoveNote>) {
    return this.folders.move(context.note, args.folder)
  }
}

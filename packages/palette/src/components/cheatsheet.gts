import Component from '@glimmer/component'
import { setOwner } from '@ember/owner'
import type Owner from '@ember/owner'
import { Kbd } from '@ember-joinery/ember'
import { available, type CommandInstance } from '../command.ts'
import { contexts as pageContexts, type ContextRegistry } from '../context.ts'
import { keyLabels } from '../keys.ts'
import { SECTIONS, type PaletteMachine, type Section } from '../machine.ts'
import { sectionTitle, translate } from '../i18n.ts'
import { messages } from '../messages.ts'

export interface CheatsheetSignature {
  Args: {
    /** The palette: its local commands and the commands of its server catalog. */
    palette: PaletteMachine
    contexts?: ContextRegistry
    /** More sections, as for the palette. */
    sections?: readonly Section[]
    /** ⌘ labels (macOS) or Ctrl labels. The default is the platform of the browser. */
    mac?: boolean
  }
  Element: HTMLElement
}

interface Row {
  title: string
  labels: string[]
}

/** The cheatsheet: the keys of the commands that the current page allows, by section. */
export default class Cheatsheet extends Component<CheatsheetSignature> {
  constructor(owner: Owner, args: CheatsheetSignature['Args']) {
    super(owner, args)
    args.palette.adopt(command => setOwner(command, owner))
  }

  get groups(): { title: string; rows: Row[] }[] {
    const context = (this.args.contexts ?? pageContexts).contextFor(document.activeElement)
    const known = new Map(SECTIONS.map(section => [section.id, section]))
    for (const section of this.args.sections ?? []) known.set(section.id, section)
    const commands = this.args.palette.allCommands.filter(
      command => command.keys?.length && !command.surface && available(command, context),
    )
    const sectionOf = (command: CommandInstance) =>
      command.section ?? (command.needs?.length ? 'page' : 'app')
    return [...known.values()]
      .sort((a, b) => a.rank - b.rank)
      .map(section => ({
        title: sectionTitle(this, section),
        rows: commands
          .filter(command => sectionOf(command) === section.id)
          .map(command => ({
            title: command.title,
            labels: keyLabels(command.keys![0]!, this.args.mac),
          })),
      }))
      .filter(group => group.rows.length > 0)
  }

  join = (labels: string[]) => labels.join(' ')

  <template>
    <section
      class='scribe-cheatsheet'
      aria-label={{translate this messages.cheatsheetLabel}}
      data-test-scribe-cheatsheet
      ...attributes
    >
      {{#each this.groups as |group|}}
        <p class='scribe-cheatsheet-section' data-test-scribe-cheatsheet-section>{{group.title}}</p>
        <ul class='scribe-cheatsheet-list'>
          {{#each group.rows as |row|}}
            <li
              class='scribe-cheatsheet-row'
              data-test-scribe-shortcut
              data-title={{row.title}}
              data-keys={{this.join row.labels}}
            >
              <span>{{row.title}}</span>
              <span class='scribe-palette-keys'>
                {{#each row.labels as |label|}}<Kbd>{{label}}</Kbd>{{/each}}
              </span>
            </li>
          {{/each}}
        </ul>
      {{else}}
        <p class='scribe-cheatsheet-empty'>{{translate this messages.cheatsheetEmpty}}</p>
      {{/each}}
    </section>
  </template>
}

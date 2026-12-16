import Component from '@glimmer/component'
import { Kbd } from '@ember-joinery/ember'
import { available, type Command } from '../command.ts'
import { contexts as pageContexts, type ContextRegistry } from '../context.ts'
import { keyLabels } from '../keys.ts'
import { bySection, mergeSections, sectionOf, type Section } from '../sections.ts'
import { sectionTitle, translate } from '../i18n.ts'
import { messages } from '../messages.ts'

export interface CheatsheetSignature {
  Args: {
    commands: readonly Command[]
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
  get groups(): { title: string; rows: Row[] }[] {
    const context = (this.args.contexts ?? pageContexts).contextFor(document.activeElement)
    const commands = this.args.commands.filter(
      command => command.keys?.length && !command.surface && available(command, context),
    )
    // As in the palette: a section that is not known comes after the known sections.
    return bySection(commands, sectionOf, mergeSections(this.args.sections)).map(group => ({
      title: sectionTitle(this, group),
      rows: group.items.map(command => ({
        title: command.title,
        labels: keyLabels(command.keys![0]!, this.args.mac),
      })),
    }))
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

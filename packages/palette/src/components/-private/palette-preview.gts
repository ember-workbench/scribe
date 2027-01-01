import Component from '@glimmer/component'

export interface PalettePreviewSignature {
  Args: { preview: Record<string, unknown> }
  Element: HTMLElement
}

/** Shows a preview value as text. */
const show = (value: unknown) =>
  typeof value === 'string'
    ? value
    : value === null || value === undefined
      ? ''
      : JSON.stringify(value)

/** The preview pane: the data of the active option. */
export default class PalettePreview extends Component<PalettePreviewSignature> {
  get fields(): { name: string; value: string }[] {
    return Object.entries(this.args.preview).map(([name, value]) => ({ name, value: show(value) }))
  }

  <template>
    <aside class='scribe-palette-preview' data-test-scribe-preview ...attributes>
      <dl>
        {{#each this.fields as |field|}}
          <dt>{{field.name}}</dt>
          <dd>{{field.value}}</dd>
        {{/each}}
      </dl>
    </aside>
  </template>
}

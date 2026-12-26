import { role } from '@harnessed-ts/core'
import { ScribeHarness } from '../../scribe-harness'

/** The roles whose `aria-label` and `placeholder` a person can read or hear. */
const ROLES = ['button', 'combobox', 'dialog', 'group', 'img', 'list', 'listbox', 'navigation']
const ROLES_ALSO = ['progressbar', 'region', 'searchbox', 'status', 'textbox']

/** Removes each `⟦…⟧` of the pseudo-locale, the inner ones first. */
function unwrap(text: string): string {
  let rest = text
  for (let last = ''; last !== rest;) {
    last = rest
    rest = rest.replace(/⟦[^⟦⟧]*⟧/g, '')
  }
  return rest
}

/**
 * The strings of a component with the msgid pseudo-locale translator (`pseudo()` of msgid).
 * Make it with `StringsHarness.at(env, host)`.
 */
export class StringsHarness extends ScribeHarness {
  /**
   * The text of the host and each `aria-label` and `placeholder` in it that still has a letter
   * outside `⟦…⟧`, after the app data in `data` is removed. Empty when each built-in string
   * went through the translator.
   */
  async untranslated(...data: string[]): Promise<string[]> {
    const strings = [await this.self.text()]
    for (const name of ['aria-label', 'placeholder']) {
      const own = await this.self.attribute(name)
      if (own !== null) strings.push(own)
    }
    for (const name of [...ROLES, ...ROLES_ALSO]) {
      const elements = this.elementBy(role(name))
      if ((await elements.count()) === 0) continue
      for (const element of await elements.all()) {
        for (const attribute of ['aria-label', 'placeholder']) {
          const value = await element.attribute(attribute)
          if (value !== null) strings.push(value)
        }
      }
    }
    return strings
      .map(text => data.reduce((rest, item) => rest.split(item).join(''), text))
      .map(text => unwrap(text).replace(/\s+/g, ' ').trim())
      .filter(text => /\p{L}/u.test(text))
  }
}

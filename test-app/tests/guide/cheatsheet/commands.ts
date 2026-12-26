// Copied from the guide page docs-app/app/templates/palette/keys-and-cheatsheet.md so that the sample runs. Keep the two the same.
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Command } from '@scribe-ts/palette'

// The command of the commands page. It is not part of the sample.
export { PinNote } from '../commands/commands.ts'

export class GoSettings extends Command {
  static id = 'go.settings'
  static title = 'Go to settings'
  static section = 'go-to'
  static keys = ['Mod+Shift+S']

  @service declare router: RouterService

  run() {
    return this.router.transitionTo('settings')
  }
}

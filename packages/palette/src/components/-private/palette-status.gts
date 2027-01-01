import type { TOC } from '@ember/component/template-only'
import { Alert, Progress, Spinner } from '@ember-joinery/ember'
import type { PaletteMachine } from '../../machine.ts'
import type { Message } from '../../message.ts'
import { messages } from '../../messages.ts'

export interface PaletteStatusSignature {
  Args: {
    palette: PaletteMachine
    isRunning: boolean
    t: (message: Message) => string
  }
}

const percent = (value: number | null) => (value === null ? null : Math.round(value * 100))

/** The error of the palette, and the command that runs with its progress. */
const PaletteStatus: TOC<PaletteStatusSignature> = <template>
  {{#if @palette.error}}
    <Alert @variant='destructive' class='scribe-palette-error' as |a|>
      <a.Description>{{@palette.error}}</a.Description>
    </Alert>
  {{/if}}

  {{#if @isRunning}}
    <div class='scribe-palette-running' role='status' data-test-scribe-palette-running>
      <Spinner @label={{@t messages.running}} />
      <span>{{@palette.command.title}}</span>
      {{#if @palette.progress}}
        <span>{{percent @palette.progress}}%</span>
        <Progress
          @value={{percent @palette.progress}}
          aria-label={{@t messages.progress}}
          class='scribe-palette-progress'
        />
      {{/if}}
    </div>
  {{/if}}
</template>

export default PaletteStatus

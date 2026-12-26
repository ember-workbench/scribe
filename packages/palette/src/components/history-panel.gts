import Component from '@glimmer/component'
import { on } from '@ember/modifier'
import { waitForPromise } from '@ember/test-waiters'
import { Alert, Badge, Button } from '@ember-joinery/ember'
import { format, type Message } from '../message.ts'
import type { Refusal, UndoEntry, UndoStack } from '../undo-stack.ts'
import { translate } from '../i18n.ts'
import { messages } from '../messages.ts'

export interface HistoryPanelSignature {
  Args: {
    undo: UndoStack
  }
  Element: HTMLElement
}

/** The text of an undo refusal (ADR 0010). `t` makes the text; the default is English. */
export function refusalText(
  refusal: Refusal,
  t: (message: Message, values?: Record<string, unknown>) => string = format,
): string {
  if (refusal.reason === 'stale')
    return refusal.actor
      ? t(messages.refusalStaleActor, { title: refusal.title, actor: refusal.actor })
      : t(messages.refusalStale, { title: refusal.title })
  if (refusal.reason === 'not-writable')
    return t(messages.refusalNotWritable, { title: refusal.title })
  return t(messages.refusalOther, { title: refusal.title, message: refusal.message })
}

/**
 * The history panel: the entries of the undo stack, newest first, with Undo and Redo, and the
 * refusal UI when the server or a local command refuses an undo.
 */
export default class HistoryPanel extends Component<HistoryPanelSignature> {
  get stack(): UndoStack {
    return this.args.undo
  }

  get refusal(): string | null {
    return this.stack.refusal ? refusalText(this.stack.refusal, this.t) : null
  }

  /** No entry to undo, or an undo or a redo runs now. */
  get cannotUndo(): boolean {
    return this.stack.busy || !this.stack.canUndo
  }

  get cannotRedo(): boolean {
    return this.stack.busy || !this.stack.canRedo
  }

  t = (message: Message, values?: Record<string, unknown>) => translate(this, message, values)

  undone = (entry: UndoEntry) => (entry.undone ? 'true' : 'false')

  undo = () => void waitForPromise(this.stack.undo())
  redo = () => void waitForPromise(this.stack.redo())
  dismiss = () => this.stack.dismiss()

  <template>
    <section
      class='scribe-history'
      aria-label={{this.t messages.historyLabel}}
      data-test-scribe-history
      ...attributes
    >
      <div class='scribe-history-actions'>
        <Button
          @variant='outline'
          @size='sm'
          disabled={{this.cannotUndo}}
          {{on 'click' this.undo}}
        >{{this.t messages.undo}}</Button>
        <Button
          @variant='outline'
          @size='sm'
          disabled={{this.cannotRedo}}
          {{on 'click' this.redo}}
        >{{this.t messages.redo}}</Button>
      </div>
      {{#if this.refusal}}
        <Alert class='scribe-history-refusal' as |a|>
          <a.Description>{{this.refusal}}</a.Description>
          <a.Action><Button @variant='ghost' @size='sm' {{on 'click' this.dismiss}}>{{this.t
                messages.dismiss
              }}</Button></a.Action>
        </Alert>
      {{/if}}
      <ol class='scribe-history-list'>
        {{#each this.stack.entries as |entry|}}
          <li
            class='scribe-history-entry'
            data-test-scribe-history-entry
            data-title={{entry.title}}
            data-undone={{this.undone entry}}
          >
            <span class={{if entry.undone 'scribe-history-undone'}}>{{entry.title}}</span>
            {{#if entry.undone}}<Badge @variant='outline'>{{this.t messages.undone}}</Badge>{{/if}}
          </li>
        {{else}}
          <li class='scribe-history-empty'>{{this.t messages.historyEmpty}}</li>
        {{/each}}
      </ol>
    </section>
  </template>
}

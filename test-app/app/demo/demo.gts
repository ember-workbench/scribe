// The live demo of the landing page (docs/site/index.html, ADR 0014). `pnpm demo:build` builds
// the test app with VITE_SCRIBE_DEMO=1 into docs/site/demo/, and the page shows it in a frame.
import Component from '@glimmer/component'
import type Owner from '@ember/owner'
import { tracked } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { fn } from '@ember/helper'
import { Button, Kbd } from '@ember-joinery/ember'
import { Search } from '@scribe-ts/ember'
import { createCommandsClient } from '@scribe-ts/commands-client'
import {
  CommandPalette,
  HistoryPanel,
  PaletteMachine,
  UndoStack,
  commandContext,
} from '@scribe-ts/palette'
import { FUNCTION_URL } from './config.ts'
import './demo.css'
import { PROVIDERS, demoHeaders, semantic, visitor, type DemoProvider } from './providers.ts'

interface ShelfOption {
  attributes: { label: string; value: string; description?: string }
}

const client = createCommandsClient({ baseUrl: `${FUNCTION_URL}/scribe`, headers: demoHeaders })
const undo = new UndoStack({ client })
const gutenberg = (id: string) => `https://www.gutenberg.org/ebooks/${encodeURIComponent(id)}`
const hybrid = PROVIDERS[0] as DemoProvider

export default class Demo extends Component {
  @tracked current: DemoProvider = hybrid
  @tracked shelf: { title: string; note: string; id: string }[] = []
  @tracked shelfError = ''
  semantic = semantic
  providers = PROVIDERS
  visitor = visitor

  palette = new PaletteMachine({
    server: {
      client,
      scope: context => (context['visitor'] ? `visitor:${context['visitor']}` : null),
      providers: { books: hybrid.provider },
    },
    undo,
    search: {
      provider: hybrid.provider,
      index: 'books',
      onSelect: hit => window.open(gutenberg(hit.id), '_blank', 'noopener'),
    },
    onResult: (_command, result) => {
      const href = (result as { href?: string } | null)?.href
      if (href) window.open(href, '_blank', 'noopener')
      void this.loadShelf()
    },
  })

  // Undo and redo in the history panel change the shelf too, so the shelf loads again often.
  timer = setInterval(() => void this.loadShelf(), 4000)

  constructor(owner: Owner, args: object) {
    super(owner, args)
    void this.loadShelf()
  }

  willDestroy() {
    super.willDestroy()
    clearInterval(this.timer)
  }

  loadShelf = async () => {
    try {
      const response = await fetch(
        `${FUNCTION_URL}/scribe/commands/shelf.remove/options?filter[step]=item`,
        { headers: demoHeaders() },
      )
      const body = (await response.json()) as { data: ShelfOption[] }
      this.shelf = body.data.map(o => ({
        id: o.attributes.value,
        title: o.attributes.label,
        note: o.attributes.description ?? '',
      }))
      this.shelfError = ''
    } catch {
      this.shelfError = 'The demo backend does not answer.'
    }
  }

  choose = (provider: DemoProvider) => {
    this.current = provider
    if (!provider.semantic) this.semantic.on = false
  }

  toggleSemantic = () => {
    this.semantic.on = !this.semantic.on
  }

  openPalette = () => {
    this.palette.open({ values: { visitor }, surfaces: [] })
  }

  isCurrent = (provider: DemoProvider) => provider.id === this.current.id

  get currentList() {
    return [this.current]
  }

  /** The typed text, so a new provider searches the same words. */
  query = ''
  remember = (params: { q: string }) => {
    this.query = params.q
  }

  <template>
    <div class="scribe-demo" {{commandContext visitor=this.visitor}}>
      <section class="scribe-demo-search" aria-label="Search">
        <div class="scribe-demo-switch" role="group" aria-label="Search provider">
          {{#each this.providers as |provider|}}
            <Button
              @variant={{if (this.isCurrent provider) "default" "outline"}}
              @size="sm"
              aria-pressed={{if (this.isCurrent provider) "true" "false"}}
              {{on "click" (fn this.choose provider)}}
            >{{provider.label}}</Button>
          {{/each}}
        </div>
        <p class="scribe-demo-detail">{{this.current.detail}}</p>
        {{#if this.current.semantic}}
          <label class="scribe-demo-semantic">
            <input
              type="checkbox"
              checked={{this.semantic.on}}
              {{on "change" this.toggleSemantic}}
            />
            Search by meaning (loads a 23 MB model in your browser)
            {{#if this.semantic.loading}}<span aria-live="polite">…</span>{{/if}}
          </label>
        {{/if}}
        {{! <Search> reads its arguments once, so a new provider renders a new <Search>. }}
        {{#each this.currentList key="id" as |current|}}
          <Search
            @provider={{current.provider}}
            @index={{current.index}}
            @perPage={{5}}
            @q={{this.query}}
            @onChange={{this.remember}}
            as |s|
          >
            <s.Input placeholder='Search 212 books: try "whale", "detective" or "frankenstien"' />
            <div class="scribe-demo-results">
              <s.Facets @field="genre" @label="Genre" />
              <div>
                <s.Error />
                <s.Empty />
                <s.Results as |hit|>
                  <s.Hit>
                    <a href={{gutenberg hit.id}} target="_blank" rel="noopener noreferrer">
                      <strong><s.Highlight @hit={{hit}} @field="title" /></strong>
                    </a>
                    <div class="scribe-demo-author"><s.Highlight
                        @hit={{hit}}
                        @field="author"
                      /></div>
                  </s.Hit>
                </s.Results>
                <s.Pagination />
              </div>
            </div>
          </Search>
        {{/each}}
      </section>

      <section class="scribe-demo-shelf" aria-label="Your shelf">
        <h2>Your shelf</h2>
        <p>
          Press
          <Kbd>⌘K</Kbd>
          or
          <Button @variant="outline" @size="sm" {{on "click" this.openPalette}}>open the palette</Button>
          and try "Put a book on my shelf". Then undo it.
        </p>
        {{#if this.shelfError}}
          <p role="alert">{{this.shelfError}}</p>
        {{else if this.shelf.length}}
          <ul>
            {{#each this.shelf as |item|}}
              <li><strong>{{item.title}}</strong>{{#if item.note}} — {{item.note}}{{/if}}</li>
            {{/each}}
          </ul>
        {{else}}
          <p class="scribe-demo-muted">Your shelf is empty.</p>
        {{/if}}
        <h3>History</h3>
        <HistoryPanel @undo={{undo}} />
      </section>

      <CommandPalette @palette={{this.palette}} />
    </div>
  </template>
}

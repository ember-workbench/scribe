// The parts of <Search>: the focus, the loading state, the cleanup, the blocks and the labels of
// the app. search-test.gts has the main paths.
import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { getWarnings, render, rerender } from '@ember/test-helpers'
import { tracked } from '@glimmer/tracking'
import { role, testId } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'
import {
  SearchError,
  type Doc,
  type Filter,
  type SearchProvider,
  type SearchQuery,
  type SearchRequest,
  type SearchResult,
} from '@scribe-ts/core'
import { Search } from '@scribe-ts/ember'
import {
  ScribeHarness,
  SearchHarness,
  SearchHighlightHarness,
  SearchPaginationHarness,
} from '@scribe-ts/test-support'
import { books, fakeBooks } from './books.ts'

/** The page: what a test reads outside the elements of the search parts. */
class PageHarness extends ScribeHarness {
  /** The label of the control that has the focus, or null. */
  async focused(): Promise<string | null> {
    const active = document.activeElement
    const label = active instanceof HTMLButtonElement ? active.labels[0] : undefined
    return label?.textContent?.replace(/\s+/g, ' ').trim() ?? null
  }

  /** The style warnings that Ember gave in this test. */
  async styleWarnings(): Promise<string[]> {
    return getWarnings()
      .filter(warning => warning.options?.id === 'ember-htmlbars.style-xss-warning')
      .map(warning => warning.message)
  }
}

/** The held providers of the current test. */
const held = new Set<HeldBooks>()

/** A provider with the books that holds each answer until the test releases it. */
class HeldBooks implements SearchProvider {
  readonly name = 'held'
  private readonly books = fakeBooks()
  readonly supports = this.books.supports
  /** The number of searches that their signal stopped. */
  @tracked stopped = 0
  private answers: (() => void)[] = []
  private starts: (() => void)[] = []

  constructor() {
    held.add(this)
  }

  search<T extends Doc = Doc>(index: string, query: SearchQuery): Promise<SearchResult<T>> {
    for (const start of this.starts.splice(0)) start()
    return new Promise((resolve, reject) => {
      this.answers.push(() => {
        if (!query.signal?.aborted) resolve(this.books.search<T>(index, query))
      })
      query.signal?.addEventListener('abort', () => {
        this.stopped += 1
        reject(query.signal?.reason)
      })
    })
  }

  multiSearch(requests: SearchRequest[]): Promise<SearchResult[]> {
    return Promise.all(requests.map(request => this.search(request.index, request.query)))
  }

  /** Resolves when the next search starts. */
  nextSearch(): Promise<void> {
    return new Promise(resolve => this.starts.push(resolve))
  }

  /** Gives the answer of each search that waits. */
  release(): void {
    for (const answer of this.answers.splice(0)) answer()
  }
}

module('Search | parts', function (hooks) {
  setupRenderingTest(hooks)
  // A test that fails can leave a search that waits. Then `settled()` of the next tests does not end.
  hooks.afterEach(function () {
    for (const provider of held) provider.release()
    held.clear()
  })

  test('keeps the focus on a facet value that stays in its place', async function () {
    const provider = fakeBooks()
    await render(
      <template>
        <Search @provider={{provider}} @index={{books}} @perPage={{50}} as |s|>
          <s.Facets @field="genre" @label="Genre" />
        </Search>
      </template>,
    )
    const genre = new SearchHarness(ember()).facets('Genre')
    const page = new PageHarness(ember())
    // `classic` is the first value before and after the change, so Glimmer does not move it.
    await genre.toggle('classic')
    await genre.isChecked('classic').should.be.true()
    await page.focused.should.equal('classic (8)')
    await genre.toggle('classic')
    await genre.isChecked('classic').should.be.false()
    await page.focused.should.equal('classic (8)')
  })

  test('does nothing for a click on the current page', async function () {
    const provider = fakeBooks()
    class Changes {
      @tracked count = 0
      add = () => {
        this.count += 1
      }
    }
    const changes = new Changes()
    await render(
      <template>
        <Search
          @provider={{provider}}
          @index={{books}}
          @perPage={{3}}
          @onChange={{changes.add}}
          as |s|
        >
          <s.Pagination />
        </Search>
        <output data-test-changes>{{changes.count}}</output>
      </template>,
    )
    const pages = new SearchPaginationHarness(ember())
    const shown = ScribeHarness.at(ember(), testId('changes'))
    await pages.goTo(2)
    await shown.text.should.equal('1')
    await pages.goTo(2)
    await shown.text.should.equal('1')
    await pages.current.should.equal(2)
  })

  test('gives no style warning of Ember', async function () {
    const provider = fakeBooks()
    await render(
      <template>
        <Search @provider={{provider}} @index={{books}} @perPage={{3}} as |s|>
          <s.Results as |hit|><s.Hit>{{hit.document.title}}</s.Hit></s.Results>
          <s.Pagination />
        </Search>
      </template>,
    )
    // The next page shows the loading state, then the ready state.
    await new SearchPaginationHarness(ember()).next()
    await new PageHarness(ember()).styleWarnings.should.eql([])
  })

  test('keeps the last hits and is busy while a new request runs', async function () {
    const provider = new HeldBooks()
    const first = provider.nextSearch()
    const rendered = render(
      <template>
        <Search @provider={{provider}} @index={{books}} @perPage={{3}} as |s|>
          <s.Results as |hit|><s.Hit>{{hit.document.title}}</s.Hit></s.Results>
          <s.Pagination />
        </Search>
      </template>,
    )
    await first
    provider.release()
    await rendered
    const search = new SearchHarness(ember())
    await search.results.isBusy.should.be.false()
    const titles = await search.results.texts()
    const second = provider.nextSearch()
    const moved = search.pagination.next()
    await second
    await rerender()
    await search.results.isBusy.should.be.true()
    await search.results.state.should.equal('loading')
    await search.results.texts.should.eql(titles)
    provider.release()
    await moved
    await search.results.isBusy.should.be.false()
    await search.results.state.should.equal('ready')
    await search.results.texts.should.not.eql(titles)
  })

  test('stops the request when the component is destroyed', async function () {
    const provider = new HeldBooks()
    class Page {
      @tracked open = true
    }
    const page = new Page()
    const first = provider.nextSearch()
    const rendered = render(
      <template>
        {{#if page.open}}
          <Search @provider={{provider}} @index={{books}} as |s|>
            <s.Results as |hit|><s.Hit>{{hit.document.title}}</s.Hit></s.Results>
          </Search>
        {{/if}}
        <output data-test-stopped>{{provider.stopped}}</output>
      </template>,
    )
    await first
    page.open = false
    await rerender()
    // A search that the component did not stop gets its answer here, so the test does not wait.
    provider.release()
    await rendered
    await new SearchHarness(ember()).should.be.absent()
    await ScribeHarness.at(ember(), testId('stopped')).text.should.equal('1')
  })

  test('shows the block of the app in the empty state and in the error', async function () {
    const provider = fakeBooks({
      failures: [new SearchError('auth', 'Bad key', { provider: 'fake', status: 401 })],
    })
    await render(
      <template>
        <Search @provider={{provider}} @index={{books}} @q="xylophonequartz" as |s|>
          <s.Error as |error|>{{error.kind}}: {{error.message}}</s.Error>
          <s.Empty>Nothing on the shelf.</s.Empty>
        </Search>
      </template>,
    )
    const search = new SearchHarness(ember())
    await search.error.text.should.match(/^auth: Bad key\s+Try again$/)
    await search.empty.should.be.absent()
    await search.error.retry()
    await search.error.should.be.absent()
    await search.empty.text.should.equal('Nothing on the shelf.')
  })

  test('tells that the filters match nothing when no text is typed', async function () {
    const provider = fakeBooks()
    const future: Filter = { field: 'year', op: 'gt', value: 3000 }
    await render(
      <template>
        <Search @provider={{provider}} @index={{books}} @filter={{future}} as |s|>
          <s.Empty />
        </Search>
      </template>,
    )
    await new SearchHarness(ember()).empty.text.should.match(
      /No results\s+No result matches the filters\./,
    )
  })

  test('shows the plain text of a field with no highlight', async function () {
    const provider = fakeBooks()
    await render(
      <template>
        <Search @provider={{provider}} @index={{books}} @q="dune" as |s|>
          <s.Results as |hit|>
            <s.Hit><s.Highlight @hit={{hit}} @field="genre" /></s.Hit>
          </s.Results>
        </Search>
      </template>,
    )
    const highlight = new SearchHighlightHarness(ember())
    await highlight.field.should.equal('genre')
    await highlight.text.should.equal('science-fiction')
    await highlight.matches.should.eql([])
  })

  test('uses the labels of the app, and the field name for a facet with no label', async function () {
    const provider = fakeBooks()
    await render(
      <template>
        <Search @provider={{provider}} @index={{books}} @perPage={{3}} as |s|>
          <s.Input @label="Search books" />
          <s.Facets @field="genre" />
          <s.Results @label="Books" as |hit|><s.Hit>{{hit.document.title}}</s.Hit></s.Results>
          <s.Pagination @label="Book pages" />
        </Search>
      </template>,
    )
    const search = new SearchHarness(ember())
    await search.input.label.should.equal('Search books')
    await search.facets('genre').values.should.include('fantasy (5)')
    await ScribeHarness.at(ember(), role('list', { name: 'Books' })).should.not.be.absent()
    await ScribeHarness.at(
      ember(),
      role('navigation', { name: 'Book pages' }),
    ).should.not.be.absent()
  })
})

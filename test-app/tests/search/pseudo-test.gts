// Every built-in string of the search parts goes through the translator: with the msgid
// pseudo-locale, each one is wrapped in ⟦…⟧. Only the app data (titles, the query) stays.
import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render } from '@ember/test-helpers'
import { testId } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'
import { pseudo } from 'msgid'
import { SearchError } from '@scribe-ts/core'
import { Search } from '@scribe-ts/ember'
import { SearchHarness, StringsHarness } from '@scribe-ts/test-support'
import { BOOKS, books, fakeBooks } from './books.ts'

module('Search | pseudo-locale', function (hooks) {
  setupRenderingTest(hooks)
  hooks.beforeEach(function () {
    this.owner.register('translator:main', pseudo(), { instantiate: false })
  })

  test('the search parts wrap each built-in string', async function () {
    const provider = fakeBooks()
    await render(
      <template>
        <div data-test-search-page>
          <Search @provider={{provider}} @index={{books}} @perPage={{5}} as |s|>
            <s.Input />
            <s.Empty />
            <s.Results as |hit|><s.Hit>{{hit.document.title}}</s.Hit></s.Results>
            <s.Pagination />
          </Search>
        </div>
      </template>,
    )
    const search = new SearchHarness(ember())
    await search.state.should.equal('ready')
    const strings = StringsHarness.at(ember(), testId('search-page'))
    const titles = BOOKS.map(book => book.title)
    // The page numbers are data too.
    await strings.untranslated(...titles).should.eql([])
    await search.input.type('xylophonequartz')
    await search.empty.should.not.be.absent()
    await strings.untranslated('xylophonequartz').should.eql([])
  })

  test('the error wraps each built-in string', async function () {
    const provider = fakeBooks({
      failures: [new SearchError('auth', 'Bad key', { provider: 'fake', status: 401 })],
    })
    await render(
      <template>
        <Search @provider={{provider}} @index={{books}} as |s|><s.Error /></Search>
      </template>,
    )
    await new SearchHarness(ember()).state.should.equal('error')
    await StringsHarness.at(ember(), testId('scribe-search-error')).untranslated().should.eql([])
  })
})

import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import { SearchError } from '@scribe-ts/core'
import { Search, messages } from '@scribe-ts/ember'
import { SearchHarness } from '@scribe-ts/test-support'
import { books, fakeBooks } from './books.ts'
import { translatorOf } from '../helpers/translator.ts'

module('Search | messages', function (hooks) {
  setupRenderingTest(hooks)

  test('the search parts show the text of the translator', async function () {
    this.owner.register(
      'translator:main',
      translatorOf({
        [messages.inputLabel.id]: 'Rechercher',
        [messages.emptyTitle.id]: 'Aucun résultat',
        [messages.emptyQuery.id]: 'Rien pour « {q} ».',
      }),
      { instantiate: false },
    )
    const provider = fakeBooks()
    await render(
      <template>
        <Search @provider={{provider}} @index={{books}} as |s|>
          <s.Input />
          <s.Empty />
        </Search>
      </template>,
    )
    const search = new SearchHarness(ember())
    await search.input.label.should.equal('Rechercher')
    await search.input.type('xylophonequartz')
    await search.empty.text.should.match(/Aucun résultat\s+Rien pour « xylophonequartz »\./)
  })

  test('the error shows the text of the translator', async function () {
    this.owner.register(
      'translator:main',
      translatorOf({ [messages.errorAuth.id]: 'La clé de recherche n’est pas valide.' }),
      { instantiate: false },
    )
    const provider = fakeBooks({
      failures: [new SearchError('auth', 'Bad key', { provider: 'fake', status: 401 })],
    })
    await render(
      <template>
        <Search @provider={{provider}} @index={{books}} as |s|>
          <s.Error />
        </Search>
      </template>,
    )
    await new SearchHarness(ember()).error.text.should.match(
      /La clé de recherche n’est pas valide\./,
    )
  })
})

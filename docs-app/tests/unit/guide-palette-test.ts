import { module, test } from 'qunit'
import { entriesOf } from 'docs-app/guide-palette'

const PAGE = [
  '# The in-browser index',
  '',
  'It needs **no server**.',
  '',
  '```ts',
  '# a comment in code, not a heading',
  '```',
  '',
  '## The `local()` engines',
  '',
  'Select the [engine](../search/providers.md) with an option.',
  '',
  '### Vector search',
].join('\n')

module('Unit | guide palette', function () {
  test('a page gives one entry, and each h2 and h3 one more', function (assert) {
    assert.deepEqual(entriesOf('search/in-browser-index.md', PAGE), [
      {
        id: '/search/in-browser-index.md',
        title: 'The in-browser index',
        page: 'The in-browser index',
        text: 'It needs no server.',
      },
      {
        id: '/search/in-browser-index.md#the-local-engines',
        title: 'The local() engines',
        page: 'The in-browser index',
        text: 'Select the engine with an option.',
      },
      {
        id: '/search/in-browser-index.md#vector-search',
        title: 'Vector search',
        page: 'The in-browser index',
        text: '',
      },
    ])
  })

  test('a heading that a page repeats gets a new anchor, as GitHub gives it', function (assert) {
    const ids = entriesOf('concepts/flags.md', '# Flags\n## Setup\n## Setup\n## Setup').map(
      entry => entry.id,
    )
    assert.deepEqual(ids, [
      '/concepts/flags.md',
      '/concepts/flags.md#setup',
      '/concepts/flags.md#setup-1',
      '/concepts/flags.md#setup-2',
    ])
  })

  test('text before the first heading and code are in no entry', function (assert) {
    const page = ['lost', '# A', 'one', '```', 'code', '## no', '```', 'two', '#### deep'].join(
      '\n',
    )
    assert.deepEqual(entriesOf('a.md', page), [
      { id: '/a.md', title: 'A', page: 'A', text: 'one two #### deep' },
    ])
    assert.deepEqual(entriesOf('a.md', 'only text'), [])
  })

  test('a second h1 has the URL of the page, and the text stops at 300 letters', function (assert) {
    const entries = entriesOf('a.md', `# A\n## A\n# B\n${'x'.repeat(400)}`)
    assert.deepEqual(
      entries.map(entry => [entry.id, entry.title, entry.page, entry.text.length]),
      [
        ['/a.md', 'A', 'A', 0],
        ['/a.md#a-1', 'A', 'A', 0],
        ['/a.md', 'B', 'A', 300],
      ],
    )
  })
})

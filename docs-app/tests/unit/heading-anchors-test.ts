import { module, test } from 'qunit'
import { role } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'
import { ScribeHarness } from '@scribe-ts/test-support'
import { linkHeadings } from 'docs-app/heading-anchors'

function prose(): HTMLElement {
  const element = document.createElement('article')
  element.innerHTML =
    '<h1>Title</h1><h2 id="setup">Setup</h2><p>…</p><h3 id="more">More</h3><h2>No id</h2>'
  return element
}

/** A link of the prose. `linkHeadings()` is a helper of the guide, not a component. */
class LinkHarness extends ScribeHarness {
  async href(): Promise<string | null> {
    return this.self.attribute('href')
  }
}

/** The links in `element`. */
const links = (element: HTMLElement) => LinkHarness.at(ember({ root: element }), role('link'))

/** The heading link of the heading `title`, in `element`. */
const anchor = (element: HTMLElement, title: string) =>
  LinkHarness.at(ember({ root: element }), role('link', { name: `Link to “${title}”` }))

/** Records the ids of the elements that scroll into view, while `run` runs. */
function scrolls(run: () => void): string[] {
  const scrolled: string[] = []
  const original = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.id)
  }
  try {
    run()
  } finally {
    Element.prototype.scrollIntoView = original
  }
  return scrolled
}

module('Unit | linkHeadings', function () {
  test('gives every h2 and h3 with an id a link to itself', async function () {
    const element = prose()
    linkHeadings(element, '')
    await anchor(element, 'Setup').href().should.equal('#setup')
    await anchor(element, 'More').href().should.equal('#more')
    await anchor(element, 'Title').should.be.absent()
    await links(element).count().should.equal(2)
  })

  test("leaves an example's own headings alone", async function () {
    const element = prose()
    element.insertAdjacentHTML(
      'beforeend',
      '<figure class="example"><div><h2 id="typography">Typography</h2></div></figure>',
    )
    linkHeadings(element, '')
    await anchor(element, 'Typography').should.be.absent()
    await links(element).count().should.equal(2)
  })

  test('scrolls to the heading the hash names', function (assert) {
    const element = prose()
    let found = false
    const scrolled = scrolls(() => (found = linkHeadings(element, '#more')))
    assert.true(found, 'it found the target')
    assert.deepEqual(scrolled, ['more'])
  })

  test('ignores a hash that names nothing, and running twice adds one link', async function (assert) {
    const element = prose()
    assert.false(linkHeadings(element, '#nothing'), 'not there (yet)')
    linkHeadings(element, '')
    await links(element).count().should.equal(2)
  })

  test('ignores a hash that is not a correct URL text, and still links the headings', async function (assert) {
    const element = prose()
    assert.false(linkHeadings(element, '#100%'))
    await links(element).count().should.equal(2)
  })

  test('reads a hash with encoded letters', function (assert) {
    const element = prose()
    element.insertAdjacentHTML('beforeend', '<h2 id="café">Café</h2>')
    assert.deepEqual(
      scrolls(() => linkHeadings(element, '#caf%C3%A9')),
      ['café'],
    )
  })
})

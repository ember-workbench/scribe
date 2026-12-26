import { module, test } from 'qunit'
import { destroy } from '@ember/destroyable'
import type RouterService from '@ember/routing/router-service'
import { routablePath, routeLinks } from 'docs-app/links'

const ROOT = '/scribe/guide/'
const HERE = 'https://ember-workbench.dev/scribe/guide/getting-started/introduction.md'

module('Unit | routablePath', function () {
  test('a link inside the guide becomes an app-relative path', function (assert) {
    assert.strictEqual(
      routablePath('/scribe/guide/servers/express.md', HERE, ROOT),
      '/servers/express.md',
    )
    assert.strictEqual(
      routablePath('installation.md', HERE, ROOT),
      '/getting-started/installation.md',
    )
    assert.strictEqual(
      routablePath('/scribe/guide/getting-started/installation.md#node', HERE, ROOT),
      '/getting-started/installation.md#node',
    )
    assert.strictEqual(routablePath('/scribe/guide', HERE, ROOT), '/')
  })

  test('the browser follows links out of the guide', function (assert) {
    assert.strictEqual(routablePath('/scribe/', HERE, ROOT), undefined, 'the project site')
    assert.strictEqual(routablePath('/scribe/demo/', HERE, ROOT), undefined, 'the demo')
    assert.strictEqual(routablePath('/real-enums/', HERE, ROOT), undefined)
    assert.strictEqual(
      routablePath('https://github.com/ember-workbench/scribe', HERE, ROOT),
      undefined,
    )
  })

  test('a jump to a heading on this page is left to the browser', function (assert) {
    assert.strictEqual(routablePath('#live-examples', HERE, ROOT), undefined)
  })

  test('served from the root, every same-origin path is the guide', function (assert) {
    const here = 'http://localhost:4200/getting-started/introduction.md'
    assert.strictEqual(routablePath('/servers/express.md', here, '/'), '/servers/express.md')
    assert.strictEqual(routablePath('http://example.com/', here, '/'), undefined)
  })

  test('a root URL with no slash at its end, and a link with a query', function (assert) {
    assert.strictEqual(
      routablePath('/scribe/guide/a.md?x=1#y', HERE, '/scribe/guide'),
      '/a.md?x=1#y',
    )
    assert.strictEqual(routablePath('/scribe/guide-2/a.md', HERE, '/scribe/guide'), undefined)
    assert.strictEqual(
      routablePath('?x=1#y', HERE, ROOT),
      '/getting-started/introduction.md?x=1#y',
      'a different query is not a jump on this page',
    )
    assert.strictEqual(
      routablePath(HERE, HERE, ROOT),
      '/getting-started/introduction.md',
      'the same page with no hash',
    )
  })
})

module('Unit | routeLinks', function (hooks) {
  let owner: object
  let paths: string[]
  let box: HTMLElement
  /** The result of the router for each click: true when the browser must do nothing. */
  let taken: boolean[]
  const stop = (event: Event) => {
    taken.push(event.defaultPrevented)
    event.preventDefault()
  }

  hooks.beforeEach(function () {
    owner = {}
    paths = []
    taken = []
    box = document.createElement('div')
    document.body.append(box)
    const router = {
      rootURL: '/',
      transitionTo: (path: string) => void paths.push(path),
    } as unknown as RouterService
    routeLinks(owner, router)
    // The browser of the tests must not leave the page.
    window.addEventListener('click', stop)
  })

  hooks.afterEach(function () {
    window.removeEventListener('click', stop)
    box.remove()
    destroy(owner)
  })

  const click = (html: string, init: MouseEventInit = {}, target = 'a, button') => {
    box.innerHTML = html
    box
      .querySelector(target)!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
  }

  test('the router takes a plain click on a link of the guide', function (assert) {
    click('<a href="/a.md">a</a>')
    click('<a href="/b.md" target="_self"><b>b</b></a>', {}, 'b')
    assert.deepEqual(paths, ['/a.md', '/b.md'])
    assert.deepEqual(taken, [true, true])
  })

  test('the browser gets each other click', function (assert) {
    click('<a href="/a.md">a</a>', { button: 1 })
    click('<a href="/a.md">a</a>', { metaKey: true })
    click('<a href="/a.md">a</a>', { ctrlKey: true })
    click('<a href="/a.md">a</a>', { shiftKey: true })
    click('<a href="/a.md">a</a>', { altKey: true })
    click('<a href="/a.md" target="_blank">a</a>')
    click('<a href="/a.md" download>a</a>')
    click('<a href="https://example.com/">a</a>')
    click('<a>a</a>')
    click('<button type="button">a</button>')
    click('<svg><a href="/a.md"><text>a</text></a></svg>', {}, 'text')
    assert.deepEqual(paths, [])
    assert.deepEqual(taken, Array(11).fill(false))
  })

  test('a click that other code took is left alone', function (assert) {
    box.addEventListener('click', event => event.preventDefault(), { once: true })
    click('<a href="/a.md">a</a>')
    assert.deepEqual(paths, [])
  })

  test('the links are plain again after the owner is destroyed', async function (assert) {
    destroy(owner)
    await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve))
    click('<a href="/a.md">a</a>')
    assert.deepEqual(paths, [])
  })
})

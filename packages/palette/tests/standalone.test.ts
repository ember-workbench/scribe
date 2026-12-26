// @vitest-environment jsdom
// The standalone bundle on a static page: no Ember app, one <script> and one <link>.
// `pnpm build` writes the bundle before the unit tests run (the gate builds first).
import { beforeAll, describe, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { configure, role } from '@harnessed-ts/core'
import { dom as domEnv } from '@harnessed-ts/dom'
import '@harnessed-ts/should/register'
import { PaletteHarness, ScribeHarness } from '@scribe-ts/test-support'
import { buildIndex } from '../src/build-index.ts'

const BUNDLE = '../dist/standalone/palette.js'

const PAGES = [
  {
    url: 'index.html',
    html: '<main><h1>Home</h1><p>Start here.</p><h2 id="about">About the site</h2></main>',
  },
  {
    url: 'guide/install.html',
    // Two headings in one section: two entries with one URL.
    html: `<main><h1>Install</h1><h2 id="node">On Node</h2><p>Use Node 24.</p>
      <section id="ruby"><h2>On Ruby</h2><h3>The gem</h3></section></main>`,
  },
]

const user = userEvent.setup()

/**
 * The palette renders in shadow roots (the CSS of the page does not reach it), so each env
 * starts in one: the search button in the target, or the dialog at the end of `<body>`.
 * Ember renders after the event, in its run loop.
 */
const dom = (host: '[data-scribe-palette]' | '[data-scribe-palette-dialog]') =>
  domEnv({
    user,
    container: document.querySelector(host)!.shadowRoot!.lastElementChild as HTMLElement,
    afterAction: () => new Promise(done => setTimeout(done, 20)),
  })
const button = () => dom('[data-scribe-palette]')

/**
 * Types in the palette one key at a time. `fill()` starts with user-event's `clear()`, which
 * does not see the focus in a shadow root (it reads `document.activeElement`).
 */
async function type(palette: PaletteHarness, text: string) {
  for (const key of text) await palette.press(key)
}
const dialog = () => dom('[data-scribe-palette-dialog]')

/** The page that holds the palette: its URL tells where a hit went. */
class PageHarness extends ScribeHarness {
  async hash(): Promise<string> {
    return location.hash
  }

  /** The title of the page, after the tasks that a hit started. */
  async title(): Promise<string> {
    // jsdom runs the script of a `javascript:` URL in a later task.
    await new Promise(done => setTimeout(done, 20))
    return document.title
  }
}

/** What the server gives for each index file, by path. A test can change an answer. */
const indexes: Record<string, () => Response> = {
  '/docs/search-index.json': () => new Response(JSON.stringify(buildIndex(PAGES))),
}

/** Puts a new target in the page, with these attributes, and mounts the palette on it. */
async function remount(attributes: Record<string, string>) {
  const { mountPalette } = (await import(/* @vite-ignore */ BUNDLE)) as {
    mountPalette: (targets: Element[]) => void
  }
  document.body.querySelector('[data-scribe-palette-dialog]')!.remove()
  const target = document.createElement('div')
  for (const [name, value] of Object.entries(attributes)) target.setAttribute(name, value)
  document.querySelector('[data-scribe-palette]')!.replaceWith(target)
  target.setAttribute('data-scribe-palette', '')
  mountPalette([target])
  await ScribeHarness.at(button(), role('button', { name: 'Search' })).self.click()
  return new PaletteHarness(dialog())
}

/** The search input of the palette: its name is its label, and it has a placeholder. */
class InputHarness extends ScribeHarness {
  async placeholder(): Promise<string | null> {
    return this.self.attribute('placeholder')
  }
}

describe('the standalone palette', () => {
  beforeAll(async () => {
    // The palette has ember-test-selectors ids (`data-test-scribe-palette`), as in the Ember tests.
    // An assertion that fails gives its message before the time limit of the test.
    configure({ testIdAttribute: 'data-test-*', retryAssertions: true, defaultTimeout: 2000 })
    history.replaceState(null, '', '/docs/index.html')
    document.body.innerHTML = `
      <header><div data-scribe-palette data-index="search-index.json"></div></header>
      <main><h1>Home</h1><h2 id="about">About the site</h2></main>`
    // The index is next to the page, so the palette finds it at /docs/search-index.json.
    vi.stubGlobal(
      'fetch',
      async (url: URL) => indexes[url.pathname]?.() ?? new Response('', { status: 404 }),
    )
    await import(/* @vite-ignore */ BUNDLE)
  })

  it('shows a search button in the target, and no palette', async () => {
    const search = ScribeHarness.at(button(), role('button', { name: 'Search' }))
    await search.should.not.be.absent()
    await new PaletteHarness(dialog()).should.be.absent()
    await new PageHarness(dialog()).hash.should.equal('')
  })

  it('Mod+K opens the palette, and a hit goes to its page and heading', async () => {
    const env = dialog()
    // The DOM driver of Harnessed presses one key, not a chord, so the user presses Ctrl+K.
    await user.keyboard('{Control>}k{/Control}')
    const palette = new PaletteHarness(env)
    await type(palette, 'about')
    await palette.labels.should.eql(['Home › About the site'])
    await palette.choose('Home › About the site')
    await palette.should.be.absent()
    await new PageHarness(env).hash.should.equal('#about')
  })

  it('the search button opens the palette, and the index URL is relative to the page', async () => {
    await ScribeHarness.at(button(), role('button', { name: 'Search' })).self.click()
    const palette = new PaletteHarness(dialog())
    await type(palette, 'node')
    await palette.labels.should.eql(['Install › On Node'])
    await palette.press('Escape')
  })

  it('names the input "Search the guide" when the target gives no label', async () => {
    await ScribeHarness.at(button(), role('button', { name: 'Search' })).self.click()
    const input = InputHarness.at(dialog(), role('combobox', { name: 'Search the guide' }))
    await input.placeholder.should.equal('Search the guide…')
    await new PaletteHarness(dialog()).press('Escape')
  })

  it('takes the label and the placeholder from the target', async () => {
    const palette = await remount({
      'data-label': 'Search the API',
      'data-placeholder': 'Find a page…',
    })
    const input = InputHarness.at(dialog(), role('combobox', { name: 'Search the API' }))
    await input.placeholder.should.equal('Find a page…')
    await palette.press('Escape')
  })

  it('loads the index again after a load that failed', async () => {
    let failures = 1
    indexes['/docs/flaky-index.json'] = () =>
      failures-- > 0
        ? new Response('', { status: 503 })
        : new Response(JSON.stringify(buildIndex(PAGES)))
    const palette = await remount({ 'data-index': 'flaky-index.json' })
    await type(palette, 'n')
    await palette.error.should.match(/flaky-index\.json gave HTTP 503$/)
    await type(palette, 'o')
    await palette.labels.should.eql(['Install › On Node'])
    await palette.error.should.equal(null)
    await palette.press('Escape')
  })

  it('does not open a hit whose URL is a script', async () => {
    const script = "javascript:void(document.title='A script of the index ran')"
    const entries = [
      { url: script, title: 'Unsafe', page: 'Unsafe', text: '' },
      { url: 'index.html#about', title: 'About', page: 'About', text: '' },
    ]
    indexes['/docs/unsafe-index.json'] = () => new Response(JSON.stringify(entries))
    const palette = await remount({ 'data-index': 'unsafe-index.json' })
    history.replaceState(null, '', '/docs/index.html')
    document.title = 'Home'
    await type(palette, 'unsafe')
    await palette.labels.should.eql(['Unsafe'])
    await palette.choose('Unsafe')
    await new PageHarness(dialog()).title.should.equal('Home')

    // A hit with a URL of the site opens.
    await ScribeHarness.at(button(), role('button', { name: 'Search' })).self.click()
    await type(palette, 'about')
    await palette.labels.should.eql(['About'])
    await palette.choose('About')
    await new PageHarness(dialog()).hash.should.equal('#about')
  })
})

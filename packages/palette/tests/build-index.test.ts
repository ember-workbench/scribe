import { describe, expect, it } from 'vitest'
import { buildIndex, indexPage } from '../src/build-index.ts'

const PAGE = `<!doctype html>
<html><head><title>Install · Guide</title><style>h2 { color: red }</style></head>
<body>
  <nav><h2 id="nav">Contents</h2><a href="/">Home</a></nav>
  <main>
    <h1 id="top">Install <code>scribe</code></h1>
    <p>Run the installer &amp; wait.</p>
    <script>const h2 = '<h2 id="fake">Not a heading</h2>'</script>
    <h2 id="node">On Node</h2>
    <p>Use   <strong>Node 24</strong>.</p>
    <h3>No id here</h3>
    <p>Some text.</p>
    <h4 id="deep">Too deep</h4>
    <p>More text.</p>
  </main>
</body></html>`

describe('indexPage', () => {
  it('gives one entry for the page and one for each h2 and h3 of <main>', () => {
    expect(indexPage('guide/install.html', PAGE)).toEqual([
      {
        url: 'guide/install.html',
        title: 'Install scribe',
        page: 'Install scribe',
        text: 'Run the installer & wait.',
      },
      {
        url: 'guide/install.html#node',
        title: 'On Node',
        page: 'Install scribe',
        text: 'Use Node 24.',
      },
      {
        url: 'guide/install.html',
        title: 'No id here',
        page: 'Install scribe',
        text: 'Some text. Too deep More text.',
      },
    ])
  })

  it('takes the <title> when the page has no h1, and the whole body when it has no <main>', () => {
    const html =
      '<title>Home &#8212; Site</title><body><p>Hello.</p><h2 id="a">A &lt;b&gt;</h2></body>'
    expect(indexPage('index.html', html)).toEqual([
      { url: 'index.html', title: 'Home — Site', page: 'Home — Site', text: 'Hello.' },
      { url: 'index.html#a', title: 'A <b>', page: 'Home — Site', text: '' },
    ])
  })
})

describe('indexPage on sections', () => {
  it('gives a heading with no id the id of the <section> that holds it', () => {
    const html = `<h1>Guide</h1>
      <section id="install"><h2>Install</h2><p>Run it.</p><h3>On Node</h3></section>
      <section><h2>No anchor</h2></section>
      <h2>After the sections</h2>`
    expect(indexPage('guide/', html).map(({ url, title }) => [url, title])).toEqual([
      ['guide/', 'Guide'],
      ['guide/#install', 'Install'],
      ['guide/#install', 'On Node'],
      ['guide/', 'No anchor'],
      ['guide/', 'After the sections'],
    ])
  })
})

describe('indexPage on attributes and character references', () => {
  it('reads the id attribute, and no attribute whose name ends with "id"', () => {
    const html = `<h1>Guide</h1><h2 data-id="7" id='node'>On Node</h2>
      <section data-section-id="9"><h2 class="deep">Deep</h2></section>`
    expect(indexPage('guide/', html).map(({ url }) => url)).toEqual([
      'guide/',
      'guide/#node',
      'guide/',
    ])
  })

  it('keeps a character reference that is not a code point as it is', () => {
    const html = '<h1>A &#99999999; B &#x110000; C &#x10FFFF; D &constructor; E</h1>'
    expect(indexPage('a.html', html)[0]?.title).toBe(
      'A &#99999999; B &#x110000; C \u{10FFFF} D &constructor; E',
    )
  })
})

describe('index entries', () => {
  it('can give two entries the same URL: the palette gives each entry its own id', () => {
    const html = '<h1>Guide</h1><section id="a"><h2>One</h2><h3>Two</h3></section>'
    expect(indexPage('guide/', html).map(entry => Object.keys(entry))).toEqual([
      ['url', 'title', 'page', 'text'],
      ['url', 'title', 'page', 'text'],
      ['url', 'title', 'page', 'text'],
    ])
  })
})

describe('buildIndex', () => {
  it('indexes each page, in order', () => {
    const pages = [
      { url: 'index.html', html: '<h1>Home</h1>' },
      { url: 'guide/install.html', html: '<h1>Install</h1><h2 id="node">Node</h2>' },
    ]
    expect(buildIndex(pages).map(entry => entry.url)).toEqual([
      'index.html',
      'guide/install.html',
      'guide/install.html#node',
    ])
  })
})

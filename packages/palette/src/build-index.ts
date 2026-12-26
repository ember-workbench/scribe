// The search index of a static site. A site runs `buildIndex` in Node at build time and writes
// the result as JSON next to its pages. `dist/standalone/palette.js` loads that file.

/** One entry of the search index: a page, or one h2 or h3 section of a page. */
export interface IndexEntry {
  /**
   * The URL of the page, with `#anchor` for a section. It is relative to the index file. Two
   * entries can have the same URL (two headings in one section), so it is not an id.
   */
  url: string
  title: string
  /** The title of the page that has the entry. */
  page: string
  text: string
}

/** One page of the site: its URL relative to the index file, and its HTML. */
export interface Page {
  url: string
  html: string
}

const ENTITIES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
])

/** The character of a character reference (`amp`, `#8212`, `#x2014`), if it is a known one. */
function character(name: string): string | undefined {
  if (name[0] !== '#') return ENTITIES.get(name.toLowerCase())
  const code = Number(/^#x/i.test(name) ? `0${name.slice(1)}` : name.slice(1))
  // A number that is not a code point stays as it is: `String.fromCodePoint` throws for it.
  return code <= 0x10ffff ? String.fromCodePoint(code) : undefined
}

const INLINE = /<\/?(?:a|abbr|b|code|em|i|kbd|mark|q|s|small|span|strong|sub|sup|u)\b[^>]*>/gi

/** HTML to plain text: no tags, entities as characters, one space for each run of white space. */
const plain = (html: string) =>
  html
    .replace(INLINE, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, name: string) => character(name) ?? entity)
    .replace(/\s+/g, ' ')
    .trim()

const TEXT_LENGTH = 300

// The `id` attribute and its value. `data-id` and other names that end with "id" do not match.
const ID = /(?:^|\s)id\s*=\s*(["'])(.+?)\1/i

/** Updates the stack of open `<section>` ids (null: no id) with the tags of `html`. */
function trackSections(stack: (string | null)[], html: string) {
  for (const [, close, attributes] of html.matchAll(/<(\/?)section\b([^>]*)>/gi)) {
    if (close) stack.pop()
    else stack.push(ID.exec(attributes!)?.[2] ?? null)
  }
}

/**
 * The entries of one page: one for the page (its h1, else its `<title>`), and one for each h2
 * and h3. It reads only `<main>` when the page has one. A heading with no `id` takes the `id`
 * of the `<section>` that holds it, else the URL of the page: a made-up anchor does not exist.
 */
export function indexPage(url: string, html: string): IndexEntry[] {
  // shortcut: regular expressions, not an HTML parser. They are enough for the generated pages
  // of the Workbench sites; use a parser if a site has headings inside comments or attributes.
  const body = html.replace(
    /<(head|title|script|style|template)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi,
    ' ',
  )
  const main = /<main\b[^>]*>([\s\S]*)<\/main>/i.exec(body)?.[1] ?? body
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(main)?.[1]
  const page = plain(h1 ?? /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? url)

  const entries: IndexEntry[] = [{ url, title: page, page, text: '' }]
  const heading = /<h([1-3])\b([^>]*)>([\s\S]*?)<\/h\1>/gi
  let last = entries[0]!
  let from = 0
  const sections: (string | null)[] = []
  const close = (to: number) => {
    last.text = plain(main.slice(from, to)).slice(0, TEXT_LENGTH)
  }
  for (let match = heading.exec(main); match; match = heading.exec(main)) {
    close(match.index)
    trackSections(sections, main.slice(from, match.index))
    from = heading.lastIndex
    if (match[1] === '1') continue
    const id = ID.exec(match[2]!)?.[2] ?? sections.at(-1)
    last = { url: id ? `${url}#${id}` : url, title: plain(match[3]!), page, text: '' }
    entries.push(last)
  }
  close(main.length)
  return entries
}

/** The search index of the pages: write it as JSON, for example to `search-index.json`. */
export function buildIndex(pages: Page[]): IndexEntry[] {
  return pages.flatMap(({ url, html }) => indexPage(url, html))
}

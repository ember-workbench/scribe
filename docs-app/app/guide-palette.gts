import Component from '@glimmer/component'
import { on } from '@ember/modifier'
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Button, Kbd } from '@ember-joinery/ember'
import type { Doc, Hit, SearchProvider, SearchQuery } from '@scribe-ts/core'
import { local } from '@scribe-ts/local'
import { CommandPalette, PaletteMachine, keyLabels } from '@scribe-ts/palette'
import { loadOnce } from './load-once.ts'

/** One search entry: a page (its h1), or one h2 or h3 section of it. */
export interface GuideEntry extends Doc {
  /** The URL of the page, with `#anchor` for a section. */
  id: string
  title: string
  page: string
  text: string
}

// Vite finds the pages at build time. Each one loads on the first search, not with the guide.
const PAGES = import.meta.glob<string>('./templates/**/*.md', { query: '?raw', import: 'default' })

/** Markdown to plain text: no emphasis, code ticks or link targets. */
const plain = (md: string) =>
  md
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** The anchor that the guide gives a heading (as GitHub does). */
const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-')

/** The entries of one page: `path` is relative to app/templates (`search/postgres.md`). */
export function entriesOf(path: string, markdown: string): GuideEntry[] {
  const url = `/${path}`
  const entries: GuideEntry[] = []
  let fenced = false
  let body: string[] = []
  const seen = new Map<string, number>()
  const flush = () => {
    const last = entries.at(-1)
    if (last) last.text = plain(body.join(' ')).slice(0, 300)
    body = []
  }
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced
    const heading = fenced ? null : /^(#{1,3}) (.+)$/.exec(line)
    if (!heading) {
      if (!fenced && !line.startsWith('```')) body.push(line)
      continue
    }
    flush()
    const title = plain(heading[2]!)
    const page = entries[0]?.page ?? title
    const h1 = heading[1] === '#'
    // A page can repeat a heading: MiniSearch needs unique ids, and GitHub adds -1, -2.
    const base = slug(title)
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    const anchor = count ? `${base}-${count}` : base
    entries.push({ id: h1 ? url : `${url}#${anchor}`, title, page, text: '' })
  }
  flush()
  return entries
}

/** The guide index. It reads the pages on the first search. */
const guide = loadOnce(async (): Promise<SearchProvider> => {
  const pages = await Promise.all(
    Object.entries(PAGES).map(async ([file, load]) =>
      entriesOf(file.replace('./templates/', ''), await load()),
    ),
  )
  const schema = { searchable: ['title', 'page', 'text'] }
  return local({ engine: 'minisearch', indexes: { guide: { schema, docs: pages.flat() } } })
})

/** The guide index as a search provider. */
const guideSearch: SearchProvider = {
  name: 'guide',
  supports: [],
  async search<T extends Doc = Doc>(index: string, query: SearchQuery) {
    return (await guide()).search<T>(index, query)
  },
  async multiSearch(requests) {
    return (await guide()).multiSearch(requests)
  },
}

const label = (hit: Hit) => {
  const { title, page } = hit.document as GuideEntry
  return title === page ? title : `${page} › ${title}`
}

/** Scrolls to the heading `id`. The prose of a page renders after its route, so it can wait. */
function scrollWhenThere(id: string) {
  const scroll = () => {
    const heading = document.getElementById(id)
    heading?.scrollIntoView()
    return Boolean(heading)
  }
  if (scroll()) return
  const observer = new MutationObserver(() => scroll() && observer.disconnect())
  observer.observe(document.body, { childList: true, subtree: true })
  setTimeout(() => observer.disconnect(), 10_000)
}

/** The Scribe palette over the guide: ⌘K / Ctrl+K, or the search button, opens it. */
export default class GuidePalette extends Component {
  @service declare router: RouterService

  keys = keyLabels('Mod+K')

  palette = new PaletteMachine({
    commands: [],
    search: { provider: guideSearch, index: 'guide', label, onSelect: hit => this.go(hit.id) },
  })

  open = () => this.palette.open()

  async go(id: string) {
    const [path, anchor] = id.split('#')
    await this.router.transitionTo(path!)
    if (!anchor) return
    history.replaceState(history.state, '', `${location.pathname}#${anchor}`)
    scrollWhenThere(anchor)
  }

  <template>
    <Button @variant='outline' @size='sm' class='guide-search' {{on 'click' this.open}}>
      <span>Search<span class='guide-search-more'> the guide</span></span>
      <span class='guide-search-keys' aria-hidden='true'>
        {{#each this.keys as |key|}}<Kbd>{{key}}</Kbd>{{/each}}
      </span>
    </Button>
    <CommandPalette @palette={{this.palette}} @placeholder='Search the guide…' />
  </template>
}

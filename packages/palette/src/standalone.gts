// The palette on a page with no Ember app: `dist/standalone/palette.js` is this module, with
// Ember, Joinery and MiniSearch in one file. It mounts on each `[data-scribe-palette]` element.
import { on } from '@ember/modifier'
import type { TOC } from '@ember/component/template-only'
import { renderComponent } from '@ember/renderer'
import { Button, Kbd } from '@ember-joinery/ember'
import type { Doc, Hit, SearchProvider } from '@scribe-ts/core'
import { local } from '@scribe-ts/local'
import CommandPalette from './components/command-palette.gts'
import { isMac, keyLabels } from './keys.ts'
import { PaletteMachine } from './machine.ts'
import type { IndexEntry } from './build-index.ts'
import '@ember-joinery/ember/tokens.css'
import '@ember-joinery/ember/joinery.css'
import './standalone.css'

/** The class of the element in each shadow root. The `dark` class goes on it too. */
const SCOPE = 'scribe-standalone'

const SearchButton: TOC<{ Args: { open: () => void; keys: string[]; shortcut: string } }> =
  <template>
    <Button
      @variant='outline'
      @size='sm'
      class='scribe-standalone-search'
      aria-keyshortcuts={{@shortcut}}
      {{on 'click' @open}}
    >
      <span>Search</span>
      <span class='scribe-standalone-keys' aria-hidden='true'>
        {{#each @keys as |key|}}<Kbd>{{key}}</Kbd>{{/each}}
      </span>
    </Button>
  </template>

/** A search provider over the JSON index at `url`. It loads the index on its first search. */
function indexAt(url: URL): SearchProvider {
  let provider: Promise<SearchProvider> | undefined
  const load = async () => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Scribe: ${url.href} gave HTTP ${response.status}`)
    // MiniSearch needs a unique id; the URL is not unique (two headings in one section).
    const entries = (await response.json()) as IndexEntry[]
    const docs = entries.map((entry, index) => ({ ...entry, id: String(index) }))
    const schema = { searchable: ['title', 'page', 'text'] }
    return local({ engine: 'minisearch', indexes: { pages: { schema, docs } } })
  }
  // A load that failed is not kept, so the next search loads the index again.
  const loaded = () =>
    (provider ??= load().catch((error: unknown) => {
      provider = undefined
      throw error
    }))
  return {
    name: 'standalone',
    supports: [],
    search: async (index, query) => (await loaded()).search(index, query),
    multiSearch: async requests => (await loaded()).multiSearch(requests),
  }
}

const hitLabel = (hit: Hit) => {
  const { title, page } = hit.document as IndexEntry & Doc
  return title === page ? title : `${page} › ${title}`
}

/**
 * Opens the page of a hit. The index is data, so only a URL of a page opens: a URL with the
 * protocol of the index, or with `http:` or `https:`. A `javascript:` URL runs no script.
 */
function openHit(hit: Hit, indexUrl: URL): void {
  const target = new URL((hit.document as IndexEntry & Doc).url, indexUrl)
  const page = target.protocol === indexUrl.protocol || /^https?:$/.test(target.protocol)
  if (page) location.assign(target.href)
}

/** Follows the color scheme of the system: Joinery's dark tokens key off the `dark` class. */
function followColorScheme(elements: Element[]) {
  if (typeof matchMedia !== 'function') return
  const dark = matchMedia('(prefers-color-scheme: dark)')
  const apply = () => elements.forEach(element => element.classList.toggle('dark', dark.matches))
  apply()
  dark.addEventListener('change', apply)
}

// The style sheet next to the bundle. Each shadow root links it; the page links it too, for the
// `@property` rules, which a shadow root ignores.
const STYLES = new URL(/* @vite-ignore */ './palette.css', import.meta.url).href

/**
 * A shadow root in `host`, with the palette styles: the CSS of the page does not reach the
 * palette, and the palette CSS does not reach the page.
 */
function shadowIn(host: Element): HTMLElement {
  const shadow = host.attachShadow({ mode: 'open' })
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = STYLES
  const into = document.createElement('div')
  into.className = SCOPE
  shadow.append(link, into)
  return into
}

/**
 * Mounts the palette: a search button in each target, and one palette dialog at the end of
 * `<body>`. The attributes of the first target give the URL of the index (`data-index`), the
 * name of the dialog and its input (`data-label`) and the placeholder (`data-placeholder`).
 */
export function mountPalette(targets: Element[]): void {
  const [first] = targets
  if (!first) return
  // The URLs in the index are relative to the index itself, so a site can live on any path.
  const indexUrl = new URL(
    first.getAttribute('data-index') ?? 'search-index.json',
    document.baseURI,
  )
  const label = first.getAttribute('data-label') ?? 'Search the guide'
  const placeholder = first.getAttribute('data-placeholder') ?? `${label}…`
  const palette = new PaletteMachine({
    commands: [],
    search: {
      provider: indexAt(indexUrl),
      index: 'pages',
      label: hitLabel,
      onSelect: hit => openHit(hit, indexUrl),
    },
  })
  const host = document.createElement('div')
  host.setAttribute('data-scribe-palette-dialog', '')
  document.body.append(host)
  const root = shadowIn(host)
  const buttons = targets.map(shadowIn)
  followColorScheme([root, ...buttons])

  // No `translator:main` on a static site: the components show English (src/i18n.ts).
  const owner = { lookup: () => undefined }
  const keys = keyLabels('Mod+K')
  const shortcut = isMac() ? 'Meta+K' : 'Control+K'
  const open = () => palette.open()
  for (const into of buttons)
    renderComponent(SearchButton, { into, owner, args: { open, keys, shortcut } })
  renderComponent(CommandPalette, {
    into: root,
    owner,
    args: { palette, label, placeholder },
  })
}

mountPalette([...document.querySelectorAll('[data-scribe-palette]')])

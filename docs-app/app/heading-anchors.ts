import { modifier } from 'ember-modifier'

/** The id that `hash` names. A hash with a wrong escape, as `#100%`, is the id as it is. */
function idOf(hash: string): string {
  const id = hash.slice(1)
  try {
    return decodeURIComponent(id)
  } catch {
    return id
  }
}

/**
 * Gives each section heading (h2, h3 with an id) a link to itself, so a section can be shared,
 * then scrolls to the heading `hash` names. Pages render after the browser has already tried
 * the hash, so without this a link like `changesets.md#setup` lands at the top. Returns whether
 * the hash's target was there to scroll to.
 */
export function linkHeadings(element: HTMLElement, hash: string): boolean {
  for (const heading of element.querySelectorAll<HTMLElement>('h2[id], h3[id]')) {
    // An example's own headings belong to the example, not to the page's outline.
    if (heading.closest('.example') || heading.querySelector('a.heading-anchor')) continue
    const link = document.createElement('a')
    link.className = 'heading-anchor'
    link.href = `#${heading.id}`
    link.setAttribute('aria-label', `Link to “${heading.textContent?.trim()}”`)
    link.textContent = '#'
    heading.append(link)
  }
  const id = idOf(hash)
  const target = id ? element.querySelector(`[id="${CSS.escape(id)}"]`) : null
  target?.scrollIntoView()
  return Boolean(target)
}

/**
 * Runs once the page's prose is in the DOM, and again as parts of it render later (API docs,
 * examples): their headings get links too, and the hash scrolls once its target appears.
 */
export const headingAnchors = modifier((element: HTMLElement) => {
  let hash = window.location.hash
  const run = () => {
    if (linkHeadings(element, hash)) hash = ''
  }
  // Adding a link is itself a mutation, but the second pass finds nothing new and stops.
  const observer = new MutationObserver(run)
  observer.observe(element, { childList: true, subtree: true })
  run()
  return () => observer.disconnect()
})
